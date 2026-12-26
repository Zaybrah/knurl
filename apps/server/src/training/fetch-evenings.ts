/**
 * Fetches the evenings with training pictures and camera logs that are new or changed on a Knurl server, for whoever has
 * its private code. Nothing is deleted there. On its own, without a build:
 *
 *   node apps/server/src/training/fetch-evenings.ts --server https://… --code-file … --to …
 *
 * It prints one line per evening, and keeps those in summary.txt: how much there is of what, and nothing about who played.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { crc32 } from "node:zlib";

/** What is used of the list at /api/training. */
interface Listed {
  id: string;
  version: number;
  from: number;
  to: number;
  pictures: number;
  logs: { phone: number; bytes: number }[];
  testOnly: boolean;
  going: boolean;
}
/** `about`: what it looked like then. `line`: for summary.txt. */
interface Fetched {
  about: string;
  line: string;
}

export interface Options {
  server: string;
  code: string;
  /** The folder for all evenings. Never one in a repository: people can be in the pictures. */
  to: string;
  /** Also an evening that can still get more. */
  going?: boolean;
  say?: (line: string) => void;
}

const KINDS = ["training", "test-only"] as const;
/** What a download has: the server isn't trusted to write anywhere else. */
const NAME = /^(training|test-only)\/(\d{4}-\d\d-\d\d-[0-9a-f]+)\/([\w-]+\.(?:jpg|jsonl))$/;

export async function fetchEvenings({ server, code, to, going = false, say = console.log }: Options): Promise<void> {
  const api = new URL("/api/training/", server);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname);
  if (api.protocol !== "https:" && !isLocal) throw new Error("The server's address has to start with https://");
  const folder = resolve(to);
  for (let up = folder; ; up = dirname(up)) {
    if (existsSync(join(up, ".git"))) throw new Error(`${folder} is in a git repository: choose another folder`);
    if (up === dirname(up)) break;
  }
  const ask = async (path: string) => {
    const res = await fetch(new URL(path, api), { headers: { authorization: `Code ${code}` }, redirect: "error" });
    if (res.status === 401) throw new Error("The server says that this isn't its code");
    if (res.status === 429) throw new Error("Too many wrong codes from here: try again in a minute");
    if (!res.ok) throw new Error(`The server answered ${res.status} to ${path || "the list"}`);
    return res;
  };

  const { evenings } = (await (await ask("")).json()) as { evenings: Listed[] };
  await mkdir(folder, { recursive: true });
  const statePath = join(folder, "fetched.json");
  const state = existsSync(statePath)
    ? (JSON.parse(await readFile(statePath, "utf8")) as Record<string, Fetched>)
    : ({} as Record<string, Fetched>);
  let fetched = 0;
  for (const e of [...evenings].reverse()) {
    const about = aboutOf(e);
    if (state[e.id]?.about === about) continue;
    if (e.going && !going) {
      say(`${when(e)} · can still get more, so not fetched yet`);
      continue;
    }
    const res = await ask(`evenings/${e.id}/file`);
    // It can have changed since the list.
    const version = Number(res.headers.get("knurl-version"));
    const files = unzip(Buffer.from(await res.arrayBuffer()));
    await put(folder, e.id, files);
    const line = lineOf(e, files);
    state[e.id] = { about: aboutOf({ ...e, version }), line };
    // After each one: the next can fail.
    await writeWhole(statePath, `${JSON.stringify(state, null, 2)}\n`);
    say(line);
    fetched++;
  }
  // Someone can have asked for that. What to do with the copy here is up to a person.
  const gone = Object.keys(state).filter((id) => !evenings.some((e) => e.id === id));
  for (const id of gone) say(`Deleted on the server, but still in this folder: ${state[id]!.line}`);
  await writeWhole(
    join(folder, "summary.txt"),
    `${Object.values(state)
      .map((f) => f.line)
      .sort()
      .join("\n")}\n`,
  );
  say(fetched === 0 ? "Nothing new." : `${fetched} new or changed, in ${folder}`);
}

/** Also what is there and what it is for: a change of those doesn't give an evening another version. */
const aboutOf = ({ version, testOnly, pictures, logs }: Listed) =>
  `${version} ${testOnly ? "test" : "train"} ${pictures} ${logs.map((l) => `${l.phone}:${l.bytes}`).join(" ")}`;

/** So that a file is never half written when this is stopped. */
async function writeWhole(path: string, text: string): Promise<void> {
  await writeFile(`${path}.part`, text);
  await rename(`${path}.part`, path);
}

/** Puts an evening in its folder, in the place of what was there of it. */
async function put(folder: string, id: string, files: Map<string, Buffer>): Promise<void> {
  const part = join(folder, `.part-${id}`);
  await rm(part, { recursive: true, force: true });
  const made = new Set<string>();
  for (const [name, data] of files) {
    if (name === "README.txt") {
      await writeWhole(join(folder, name), data.toString());
      continue;
    }
    const [, kind, evening, file] = NAME.exec(name) ?? [];
    if (!kind || !evening?.endsWith(`-${id}`)) throw new Error(`The download has a file that isn't expected: ${name}`);
    await mkdir(join(part, kind, evening), { recursive: true });
    await writeFile(join(part, kind, evening, file!), data);
    made.add(`${kind}/${evening}`);
  }
  for (const kind of KINDS) {
    await mkdir(join(folder, kind), { recursive: true });
    for (const old of await readdir(join(folder, kind)))
      if (old.endsWith(`-${id}`)) await rm(join(folder, kind, old), { recursive: true });
  }
  for (const path of made) await rename(join(part, path), join(folder, path));
  await rm(part, { recursive: true, force: true });
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (t: Date) => `${two(t.getHours())}:${two(t.getMinutes())}`;
function when({ from, to }: Listed): string {
  const [a, b] = [new Date(from), new Date(to)];
  return `${a.getFullYear()}-${two(a.getMonth() + 1)}-${two(a.getDate())} ${clock(a)}-${clock(b)}`;
}
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** For example: 2026-12-23 20:02-23:10 · 4 games · phone A: 184 pictures, 4 logs (3.1 MB), for training */
function lineOf(e: Listed, files: Map<string, Buffer>): string {
  const games = new Set<number>();
  const phones = new Map<string, { pictures: number; logs: number; bytes: number; kinds: Set<string> }>();
  for (const [name, data] of files) {
    const [, kind, , file] = NAME.exec(name) ?? [];
    if (file !== "pictures.jsonl" && file !== "logs.jsonl") continue;
    for (const text of data.toString().split("\n").filter(Boolean)) {
      const { phone, game, file: of } = JSON.parse(text) as { phone: string; game: number; file: string };
      const p = phones.get(phone) ?? { pictures: 0, logs: 0, bytes: 0, kinds: new Set<string>() };
      phones.set(phone, p);
      games.add(game);
      p.kinds.add(kind === "training" ? "for training" : "only for testing");
      if (file === "pictures.jsonl") p.pictures++;
      else {
        p.logs++;
        p.bytes += files.get(name.replace(file, of))?.length ?? 0;
      }
    }
  }
  const each = [...phones]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([letter, p]) => {
      const logs = p.logs > 0 ? `${many(p.logs, "log")} (${(p.bytes / 1e6).toFixed(1)} MB)` : "no log";
      return `phone ${letter}: ${many(p.pictures, "picture")}, ${logs}, ${[...p.kinds].join(" and ")}`;
    });
  return [when(e), many(games.size, "game"), ...each].join(" · ");
}

/** Reads a ZIP of this server, in which nothing is compressed. Fails when it isn't whole. */
export function unzip(file: Buffer): Map<string, Buffer> {
  const end = file.length - 22;
  const is = (at: number, what: string) => at >= 0 && file.toString("latin1", at, at + 4) === what;
  const whole = (ok: boolean) => {
    if (!ok) throw new Error("The download isn't whole: try again");
  };
  whole(is(end, "PK\x05\x06"));
  const out = new Map<string, Buffer>();
  let at = file.readUInt32LE(end + 16);
  for (let i = file.readUInt16LE(end + 10); i > 0; i--) {
    whole(is(at, "PK\x01\x02"));
    const length = file.readUInt16LE(at + 28);
    const name = file.toString("utf8", at + 46, at + 46 + length);
    const local = file.readUInt32LE(at + 42);
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(from, from + file.readUInt32LE(at + 24));
    whole(crc32(data) === file.readUInt32LE(at + 16));
    out.set(name, data);
    at += 46 + length;
  }
  return out;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      server: { type: "string" },
      "code-file": { type: "string" },
      to: { type: "string" },
      going: { type: "boolean" },
    },
  });
  const { server, "code-file": codeFile, to, going } = values;
  try {
    if (!server || !codeFile || !to)
      throw new Error("It takes --server https://…, --code-file with the private code in it, and --to a folder");
    // Not as an argument: those stay in the history of the shell, and other programs can see them.
    const code = (await readFile(codeFile, "utf8")).trim();
    await fetchEvenings({ server, code, to, ...(going && { going }) });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
