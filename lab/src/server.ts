import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Source } from "./format";
import { pictureOf } from "./judge";
import type { Known, Lab, OpenSet } from "./lab";
import { sha256 } from "./lock";
import { compare, type Result, resultOf, type Totals } from "./result";
import { SeenSchema, type Store } from "./store";
import { inWords } from "./words";

/** Only this computer: the photos are of somebody's home. */
const HOST = "127.0.0.1";
const MOST_BYTES = 100_000;

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export interface Asset {
  file: string;
  type: string;
}

interface Answer {
  status?: number;
  type?: string;
  body: string | Buffer;
}

class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A set that is open. `truth`: where what was thrown comes from. */
export interface SetInfo {
  name: string;
  boardIsKnown: boolean;
  turns: number;
  truth: string;
  note?: string | undefined;
  known?: Known | undefined;
}

export interface ClosedSet {
  name: string;
  refused: string;
  isLocked: boolean;
}

/** What the page knows of the Lab. */
export interface LabInfo {
  folder: string;
  sets: (SetInfo | ClosedSet)[];
  models: { name: string; sha256: string }[];
}

/** How far a model is with a set. The totals are there once it has seen every photo. */
export interface Progress {
  photos: number;
  seen: number;
  totals: Totals | null;
}

/**
 * The page and what it needs. It only gives out the files in `assets`, and pictures and models of which the page knows the
 * SHA-256: nobody can ask for a file by its name. `assets`: by their address, "/" is the page itself.
 */
export async function startServer(
  lab: Lab,
  store: Store,
  assets: ReadonlyMap<string, Asset>,
  port: number,
): Promise<Server> {
  const server = createServer((req, res) => {
    answer(req)
      .catch((e: unknown): Answer => {
        if (e instanceof Refused) return { status: e.status, type: "text/plain", body: e.message };
        console.error(e);
        return { status: 500, type: "text/plain", body: String(e) };
      })
      .then(({ status = 200, type = "application/json", body }) => {
        res.writeHead(status, { ...HEADERS, "Content-Type": type }).end(body);
      })
      .catch(() => res.destroy());
  });

  const answer = async (req: IncomingMessage): Promise<Answer> => {
    const { pathname, searchParams } = new URL(req.url ?? "/", `http://${HOST}`);
    checkSender(req, pathname, (server.address() as AddressInfo).port);
    const asked = `${req.method} ${pathname}`;
    const param = (name: string) => searchParams.get(name) ?? "";
    const set = () => {
      const found = lab.sets.find((s) => s.name === param("set"));
      if (!found || "refused" in found) throw new Refused(404, found?.refused ?? "There is no such set");
      return found.source;
    };
    const model = (name = "model") => {
      if (!lab.models.has(param(name))) throw new Refused(404, "There is no such model");
      return param(name);
    };
    if (asked === "PUT /api/seen") {
      // A page that was open before an update, or the other way round. The first look stays, so it has to be the right one.
      if (param("detector") !== store.versions.detector)
        throw new Refused(409, "Close this page and start the Failure Explorer again.");
      const picture = param("picture");
      if (!lab.pictures.has(picture)) throw new Refused(404, "There is no such photo");
      const seen = SeenSchema.safeParse(parsed(await bodyOf(req)));
      if (!seen.success) throw new Refused(400, seen.error.message);
      return json({ was: store.add(model(), picture, seen.data) });
    }
    if (req.method !== "GET") throw new Refused(405, "The Lab doesn't know this");
    if (asked === "GET /api/lab") return json(infoOf(lab));
    if (asked === "GET /api/pictures") {
      const all = lookedAt(set());
      const seen = store.seen(model(), all);
      return json({ all, left: all.filter((p) => !seen.has(p)) });
    }
    if (asked === "GET /api/progress") {
      const [source, by] = [set(), model()];
      const photos = new Set(lookedAt(source));
      const seen = made.has(keyOf(source, by)) ? photos.size : store.seen(by, photos).size;
      const totals = seen === photos.size ? result(source, by).totals : null;
      return json({ photos: photos.size, seen, totals } satisfies Progress);
    }
    if (asked === "GET /api/result") return json(result(set(), model()));
    if (asked === "GET /api/comparison") {
      const [source, first, second] = [set(), model("first"), model("second")];
      const comparison = compare(result(source, first), result(source, second));
      const names = [first, second].map((m) => lab.models.get(m)!.name) as [string, string];
      return json({ ...comparison, ...inWords(comparison, names, source.boardIsKnown) });
    }
    const [, kind, hash] = pathname.split("/");
    const picture = kind === "picture" && lab.pictures.get(hash!);
    if (picture) return { type: typeOf(picture.file), body: same(picture.folder.read(picture.file), hash!) };
    const file = kind === "model" && lab.models.get(hash!)?.file;
    if (file) return { type: "application/octet-stream", body: same(readFileSync(file), hash!) };
    const asset = assets.get(pathname);
    if (!asset) throw new Refused(404, "There is nothing here");
    return { type: asset.type, body: readFileSync(asset.file) };
  };

  /** What a model saw doesn't change once it has seen all of a set, and working it out for thousands of photos takes a while. */
  const made = new Map<string, Result>();
  const keyOf = (source: Source, model: string) => `${model} ${source.fingerprint} ${source.name}`;
  const result = (source: Source, model: string): Result => {
    const known = made.get(keyOf(source, model));
    if (known) return known;
    const pictures = lookedAt(source);
    const seen = store.seen(model, pictures);
    // Two models with other photos can't be compared.
    if (pictures.some((p) => !seen.has(p))) throw new Refused(409, "This model hasn't looked at all photos yet");
    const all = resultOf(source, model, seen, store.versions);
    store.keep(all);
    made.set(keyOf(source, model), all);
    return all;
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  return server;
}

/**
 * Another site that is open in the browser can send requests to this computer too. It can't read the answers, but it also
 * can't get any. `Host`: a name that somebody pointed at this computer isn't ours.
 */
function checkSender({ headers }: IncomingMessage, pathname: string, port: number): void {
  if (headers.host !== `${HOST}:${port}` && headers.host !== `localhost:${port}`)
    throw new Refused(403, "Only for this computer");
  const from = headers["sec-fetch-site"];
  // A link to the page is fine.
  if (from !== undefined && from !== "same-origin" && from !== "none" && pathname !== "/")
    throw new Refused(403, "Not for another site");
}

const json = (value: unknown): Answer => ({ body: JSON.stringify(value) });

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refused(400, "That isn't JSON");
  }
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  // To the end, also when it is too much: stopping halfway closes the connection, and then the answer doesn't arrive.
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size <= MOST_BYTES) parts.push(part);
  }
  if (size > MOST_BYTES) throw new Refused(413, "That is too much");
  return Buffer.concat(parts).toString("utf8");
}

/** A file that changed since the Lab was opened isn't the one that the result would be about. */
function same(data: Buffer, hash: string): Buffer {
  if (sha256(data) !== hash) throw new Refused(410, "This file has changed. Start the Lab again.");
  return data;
}

const lookedAt = (source: Source): string[] => source.turns.flatMap((t) => pictureOf(t)?.sha256 ?? []);

const typeOf = (file: string): string =>
  /\.png$/i.test(file) ? "image/png" : /\.webp$/i.test(file) ? "image/webp" : "image/jpeg";

const TRUTH = { marked: "Marked by eye", deepdarts: "From the dataset" };

function infoOf(lab: Lab): LabInfo {
  const about = (s: OpenSet): SetInfo | ClosedSet =>
    "refused" in s
      ? s
      : {
          ...{ name: s.name, boardIsKnown: s.source.boardIsKnown, turns: s.source.turns.length },
          ...{ truth: TRUTH[s.type], note: s.note, known: s.known },
        };
  return {
    folder: lab.folder,
    sets: lab.sets.map(about),
    models: [...lab.models].map(([sha256, { name }]) => ({ name, sha256 })),
  };
}
