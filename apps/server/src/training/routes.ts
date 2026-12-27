import {
  TRAINING_CONTENT_TYPE,
  TRAINING_PICTURE_SIDE,
  TRAINING_REQUEST_BYTES,
  unpackPicture,
} from "@knurl/protocol/training";
import {
  cleanLog,
  TRAINING_LOG_CONTENT_TYPE,
  TRAINING_LOG_REQUEST_BYTES,
  unpackLog,
} from "@knurl/protocol/training-log";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { addressKey } from "../address";
import type { Hub } from "../hub";
import { exportEntries } from "./export";
import { cleanJpeg } from "./jpeg";
import type { Saved, TrainingStore } from "./training-store";
import { zip, ZIP_MAX_BYTES, ZIP_MAX_ENTRIES } from "./zip";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WRONG_CODES_PER_MINUTE = 5;
const PICTURES_PER_MINUTE = 30;
const PICTURES_PER_DAY = 1500;
/** Two a minute while it plays, and more after it was offline. */
const LOGS_PER_MINUTE = 30;
const LOGS_PER_DAY = 3000;
const LINKS_PER_MINUTE = 20;
/** What a phone chooses as its key: 32 random bytes. */
const KEY = /^[\w-]{43}$/;
/** A phone that was offline can send what it has for this long. */
const MAX_AGE_MS = 2 * DAY;
/** A download is asked for with the code, and then fetched by the browser itself, which can't send it along. */
const LINK_MS = MINUTE;

interface TrainingRoutes {
  store: TrainingStore;
  now: () => number;
  turnTestEvening: Hub["turnTestEvening"];
}

/** Counts per key in fixed windows. */
function counter(windowMs: number, now: () => number) {
  const windows = new Map<string | number, { count: number; since: number }>();
  const current = (key: string | number) => {
    const w = windows.get(key);
    return w && now() - w.since < windowMs ? w : undefined;
  };
  return {
    count: (key: string | number) => current(key)?.count ?? 0,
    /** Seconds until it starts again. */
    left: (key: string | number) => Math.max(1, Math.ceil(((current(key)?.since ?? now()) + windowMs - now()) / 1000)),
    add: (key: string | number) => {
      const w = current(key);
      if (w) w.count++;
      else {
        for (const [k, old] of windows) if (now() - old.since >= windowMs) windows.delete(k);
        windows.set(key, { count: 1, since: now() });
      }
    },
  };
}

/**
 * /api/training: pictures and camera logs from the phones that the owner of this server let in. Two ways in, both in a header and never
 * in an address, because addresses end up in logs and in the browser's history:
 *
 * - `Authorization: Code …`, the private code: everything.
 * - `Authorization: Bearer …`, a phone's own key: send pictures and logs, delete that phone's, and start or end a test
 *   evening. After it was stopped or removed: only ask what is left of it, and delete that.
 * - `Authorization: Link …`, what is behind the # of a link: turn on one phone, once.
 */
export function trainingRoutes({ store, now, turnTestEvening }: TrainingRoutes) {
  const wrongCodes = counter(MINUTE, now);
  const linkAsks = counter(MINUTE, now);
  const limits = {
    pictures: { minute: counter(MINUTE, now), day: counter(DAY, now), of: [PICTURES_PER_MINUTE, PICTURES_PER_DAY] },
    logs: { minute: counter(MINUTE, now), day: counter(DAY, now), of: [LOGS_PER_MINUTE, LOGS_PER_DAY] },
  } as const;
  /** Downloads that were asked for and not fetched yet: of one evening, or of everything. */
  const links = new Map<string, { evening: string | undefined; until: number }>();

  const credential = (req: FastifyRequest, scheme: string) => {
    const [kind, value] = (req.headers.authorization ?? "").split(" ", 2);
    return kind === scheme && value ? value : null;
  };
  const tooMany = (reply: FastifyReply, seconds: number, error: string) =>
    reply.code(429).header("retry-after", String(seconds)).send({ error });

  /** Above the limit also a right code is refused: otherwise it would still stand out. */
  const withCode = async (req: FastifyRequest, reply: FastifyReply) => {
    const address = addressKey(req.ip);
    if (wrongCodes.count(address) >= WRONG_CODES_PER_MINUTE)
      return tooMany(reply, wrongCodes.left(address), "Too many wrong codes; try again later");
    const code = credential(req, "Code");
    if (code !== null && store.isCode(code)) return;
    // Without any code it's no guess.
    if (code !== null) wrongCodes.add(address);
    return reply.code(401).send({ error: "Wrong code" });
  };
  const phones = new WeakMap<FastifyRequest, number>();
  const phoneOf = (req: FastifyRequest) => phones.get(req)!;
  /** When a phone started sending. */
  const from = new WeakMap<FastifyRequest, number>();
  const withKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const key = credential(req, "Bearer");
    const phone = key === null ? null : store.phoneOf(key);
    if (phone === null) return reply.code(401).send({ error: "This phone may not send pictures" });
    phones.set(req, phone);
  };
  /** Also a phone that was stopped or removed. Only for asking what is left of it, and deleting that. */
  const withAnyKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const key = credential(req, "Bearer");
    const phone = key === null ? null : store.phoneOf(key, "off");
    if (phone === null) return withKey(req, reply);
    phones.set(req, phone);
  };

  return (app: FastifyInstance, _options: object, done: () => void) => {
    app.addHook("onRequest", async (_req, reply) => void reply.header("cache-control", "no-store"));
    // What goes wrong here names files and folders of the server: that is for its log.
    app.setErrorHandler<FastifyError>((err, req, reply) => {
      if ((err.statusCode ?? 500) < 500) return reply.send(err);
      req.log.error({ err }, "training pictures: a request failed");
      return reply.code(500).send({ error: "The server couldn't do that" });
    });
    app.addContentTypeParser(
      [TRAINING_CONTENT_TYPE, TRAINING_LOG_CONTENT_TYPE],
      { parseAs: "buffer" },
      (_req, body, parsed) => parsed(null, body),
    );

    // Before the file itself is read, so that nobody else can make the server take one in.
    const mayUpload = (what: keyof typeof limits) => async (req: FastifyRequest, reply: FastifyReply) => {
      await withKey(req, reply);
      if (reply.sent) return;
      const phone = phoneOf(req);
      const { minute, day, of } = limits[what];
      if (day.count(phone) >= of[1]) return tooMany(reply, day.left(phone), `Enough ${what} for today`);
      if (minute.count(phone) >= of[0]) return tooMany(reply, minute.left(phone), `Too many ${what} at once`);
      minute.add(phone);
      from.set(req, now());
    };
    const answer = (req: FastifyRequest, reply: FastifyReply, what: keyof typeof limits, saved: Saved) => {
      // In every answer: from then on what the phone makes is from after its last delete.
      const deletes = store.deletesOf(phoneOf(req));
      if (saved === "gone") return reply.code(410).send({ error: "That game is gone", deletes });
      if (saved === "deleted") return reply.code(410).send({ error: "Deleted", deletes });
      if (saved === "enough") return reply.code(413).send({ error: "Enough log of this game", deletes });
      if (saved !== "saved") return reply.code(507).send({ error: "No room for more", storage: saved });
      limits[what].day.add(phoneOf(req));
      return reply.code(201).send({ deletes });
    };
    app.post<{ Body: unknown }>(
      "/pictures",
      { onRequest: mayUpload("pictures"), bodyLimit: TRAINING_REQUEST_BYTES },
      async (req, reply) => {
        const picture = Buffer.isBuffer(req.body) ? unpackPicture(req.body) : null;
        const jpeg = picture && cleanJpeg(picture.jpeg);
        if (!jpeg || Math.max(jpeg.width, jpeg.height) > TRAINING_PICTURE_SIDE)
          return reply.code(400).send({ error: "Not a training picture" });
        const { info } = picture;
        const saved = info.age > MAX_AGE_MS ? "gone" : await store.save(phoneOf(req), info, jpeg, from.get(req)!);
        return answer(req, reply, "pictures", saved);
      },
    );
    app.post<{ Body: unknown }>(
      "/logs",
      { onRequest: mayUpload("logs"), bodyLimit: TRAINING_LOG_REQUEST_BYTES },
      async (req, reply) => {
        const part = Buffer.isBuffer(req.body) ? unpackLog(req.body) : null;
        const log = part && cleanLog(Buffer.from(part.lines).toString());
        if (!log) return reply.code(400).send({ error: "Not a camera log" });
        const { info } = part;
        const saved = info.age > MAX_AGE_MS ? "gone" : await store.saveLog(phoneOf(req), info, log, from.get(req)!);
        return answer(req, reply, "logs", saved);
      },
    );

    app.get("/phone", { onRequest: withKey }, async (req) => {
      const { id, pictures, lastLog, link, allows } = store.phones().find((p) => p.id === phoneOf(req))!;
      const deletes = store.deletesOf(id);
      return { id, pictures, lastLog, link, allows, deletes, storage: await store.storage() };
    });
    app.patch<{ Body: unknown }>("/phone", { onRequest: withKey }, (req, reply) => {
      const allows = (req.body as { allows?: unknown } | null | undefined)?.allows;
      if (typeof allows !== "boolean") return reply.code(400).send({ error: "allows must be true or false" });
      return store.setAllows(phoneOf(req), allows)
        ? reply.code(204).send()
        : reply.code(409).send({ error: "This phone was turned on with the code" });
    });
    app.delete("/phone", { onRequest: withKey }, (req, reply) => {
      store.removePhone(phoneOf(req));
      return reply.code(204).send();
    });
    app.get("/phone/left", { onRequest: withAnyKey }, (req, reply) => reply.send(store.left(phoneOf(req))));
    app.delete("/phone/pictures", { onRequest: withAnyKey }, async (req) => {
      const downloaded = store.wasDownloaded(phoneOf(req));
      const deleted = await store.delete({ phone: phoneOf(req) });
      return { deleted, downloaded, deletes: store.deletesOf(phoneOf(req)) };
    });

    const mayAskLink = async (req: FastifyRequest, reply: FastifyReply) => {
      const address = addressKey(req.ip);
      if (linkAsks.count(address) >= LINKS_PER_MINUTE)
        return tooMany(reply, linkAsks.left(address), "Too many at once; try again later");
      linkAsks.add(address);
      if (credential(req, "Link") === null) return reply.code(401).send({ error: "It takes a link" });
    };
    const NO_LINK = { error: "This link doesn't work any more" };
    // Looking at the link doesn't use it up: some apps open one by themselves.
    app.get("/phones/link", { onRequest: mayAskLink }, (req, reply) =>
      store.linkWorks(credential(req, "Link")!) ? reply.code(204).send() : reply.code(410).send(NO_LINK),
    );
    app.post<{ Body: unknown }>("/phones/link", { onRequest: mayAskLink }, (req, reply) => {
      const { key, allows } = (req.body ?? {}) as { key?: unknown; allows?: unknown };
      if (typeof key !== "string" || !KEY.test(key) || typeof allows !== "boolean")
        return reply.code(400).send({ error: "It takes a key that the phone chose, and allows: true or false" });
      const phone = store.addPhoneByLink(credential(req, "Link")!, key, allows);
      return phone ? reply.code(201).send(phone) : reply.code(410).send(NO_LINK);
    });

    app.post<{ Body: unknown }>("/test-evening", { onRequest: withKey }, (req, reply) => {
      const { room, clientId, on } = (req.body ?? {}) as { room?: unknown; clientId?: unknown; on?: unknown };
      if (typeof room !== "string" || typeof clientId !== "string" || typeof on !== "boolean")
        return reply.code(400).send({ error: "It takes a room, this phone's clientId there, and on: true or false" });
      const done = turnTestEvening(room.toUpperCase(), clientId, on);
      if (done === "not-there") return reply.code(403).send({ error: "Only for a phone that saves pictures there" });
      if (done === "playing") return reply.code(409).send({ error: "Only between games" });
      if (done === "failed") return reply.code(500).send({ error: "The server couldn't do that" });
      return reply.code(204).send();
    });

    app.get("/", { onRequest: withCode }, async () => ({
      ...store.usage(),
      storage: await store.storage(),
      disk: await store.disk(),
      evenings: store.evenings(),
      gone: store.goneEvenings(),
      phones: store.phones(),
      link: store.link(),
    }));
    app.post("/link", { onRequest: withCode }, (_req, reply) => reply.code(201).send(store.makeLink()));
    app.delete("/link", { onRequest: withCode }, (_req, reply) =>
      store.cancelLink() ? reply.code(204).send() : reply.code(404).send({ error: "There is no link" }),
    );
    app.post<{ Body: unknown }>("/phones", { onRequest: withCode }, (req, reply) => {
      const { key } = (req.body ?? {}) as { key?: unknown };
      if (key !== undefined && (typeof key !== "string" || !KEY.test(key)))
        return reply.code(400).send({ error: "It takes the key that this phone had before, or nothing" });
      return reply.code(201).send(store.addPhone(key));
    });
    app.delete<{ Params: { id: string } }>("/phones/:id", { onRequest: withCode }, (req, reply) =>
      store.removePhone(Number(req.params.id))
        ? reply.code(204).send()
        : reply.code(404).send({ error: "Phone not found" }),
    );
    app.patch<{ Params: { id: string }; Body: unknown }>("/phones/:id", { onRequest: withCode }, (req, reply) => {
      const testOnly = (req.body as { testOnly?: unknown } | null | undefined)?.testOnly;
      if (typeof testOnly !== "boolean") return reply.code(400).send({ error: "testOnly must be true or false" });
      return store.setPhoneTestOnly(Number(req.params.id), testOnly)
        ? reply.code(204).send()
        : reply.code(404).send({ error: "Phone not found" });
    });
    app.delete<{ Params: { id: string } }>("/phones/:id/pictures", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({ phone: Number(req.params.id) }),
    }));
    app.patch<{ Params: { id: string }; Body: unknown }>("/evenings/:id", { onRequest: withCode }, (req, reply) => {
      const testOnly = (req.body as { testOnly?: unknown } | null | undefined)?.testOnly;
      if (typeof testOnly !== "boolean") return reply.code(400).send({ error: "testOnly must be true or false" });
      const done = store.setTestOnly(req.params.id, testOnly);
      if (done === "gone") return reply.code(404).send({ error: "Evening not found" });
      if (done === "fixed") return reply.code(409).send({ error: "This was a test evening" });
      return reply.code(204).send();
    });
    /** `?phone=2`: only that phone's. */
    app.delete<{ Params: { id: string }; Querystring: { phone?: string } }>(
      "/evenings/:id",
      { onRequest: withCode },
      async (req) => {
        const { phone } = req.query;
        return {
          deleted: await store.delete({ evening: req.params.id, ...(phone !== undefined && { phone: Number(phone) }) }),
        };
      },
    );
    app.get<{ Params: { id: string } }>("/evenings/:id", { onRequest: withCode }, (req, reply) => {
      const evening = store.evening(req.params.id);
      if (!evening) return reply.code(404).send({ error: "Evening not found" });
      const { pictures, logs, ...rest } = evening;
      return reply.send({
        ...rest,
        /** The phones that have one. */
        logs: [...new Set(logs.map((l) => l.phone))],
        pictures: pictures.map(({ id, phone, game, turn, dart, why, takenAt, board }) => {
          return { id, phone, game, turn, dart, why, takenAt, whole: board === null };
        }),
      });
    });
    app.get<{ Params: { id: string } }>("/pictures/:id", { onRequest: withCode }, async (req, reply) => {
      const file = await store.file(req.params.id);
      if (!file) return reply.code(404).send({ error: "Picture not found" });
      return reply.type("image/jpeg").header("x-content-type-options", "nosniff").send(file);
    });

    const link = (evening?: string) => (_req: FastifyRequest, reply: FastifyReply) => {
      const { files, bytes } = store.sizeOf(evening);
      if (files === 0) return reply.code(404).send({ error: "Nothing to download" });
      if (bytes > ZIP_MAX_BYTES || files > ZIP_MAX_ENTRIES)
        return reply.code(413).send({ error: "Too much for one file; download the evenings one by one" });
      for (const [token, l] of links) if (now() > l.until) links.delete(token);
      const token = randomBytes(32).toString("base64url");
      links.set(token, { evening, until: now() + LINK_MS });
      return reply.code(201).send({ url: `/api/training/download/${token}` });
    };
    app.post<{ Params: { id: string } }>("/evenings/:id/download", { onRequest: withCode }, (req, reply) =>
      link(req.params.id)(req, reply),
    );
    app.post("/download", { onRequest: withCode }, link());
    /** What the page and a script download. An evening is only downloaded when all of the file has gone out. */
    const download = (reply: FastifyReply, ids: readonly string[], about = "") => {
      const versions = new Map<string, { version: number; phones: readonly number[] }>();
      function* evenings() {
        for (const id of ids) {
          store.compareScores(id);
          const version = store.versionOf(id);
          const e = store.evening(id);
          if (!e) continue;
          versions.set(id, { version, phones: e.phones });
          yield e;
        }
      }
      async function* file() {
        yield* zip(
          exportEntries(
            evenings(),
            (id) => store.file(id),
            (id) => store.logPart(id),
          ),
        );
        for (const [id, { version, phones }] of versions) store.setDownloaded(id, version, phones);
      }
      const name = `knurl-training-${new Date(now()).toISOString().slice(0, 10)}${about}.zip`;
      return reply
        .type("application/zip")
        .header("content-disposition", `attachment; filename="${name}"`)
        .send(Readable.from(file()));
    };
    // For a script, which can send the code in a header itself: see fetch-evenings.ts.
    // Not for HEAD: that would count as a download.
    app.get<{ Params: { id: string } }>(
      "/evenings/:id/file",
      { onRequest: withCode, exposeHeadRoute: false },
      (req, reply) => {
        const { id } = req.params;
        const { files, bytes } = store.sizeOf(id);
        if (files === 0) return reply.code(404).send({ error: "Evening not found" });
        if (bytes > ZIP_MAX_BYTES || files > ZIP_MAX_ENTRIES)
          return reply.code(413).send({ error: "Too much for one file" });
        return download(reply.header("knurl-version", String(store.versionOf(id))), [id], `-${id}`);
      },
    );

    // A link works once. Not for HEAD, or a browser that only looks first would use it up.
    app.get<{ Params: { token: string } }>("/download/:token", { exposeHeadRoute: false }, (req, reply) => {
      const l = links.get(req.params.token);
      links.delete(req.params.token);
      if (!l || now() > l.until) return reply.code(404).send({ error: "This link doesn't work any more" });
      if (l.evening !== undefined) return download(reply, [l.evening], `-${l.evening}`);
      return download(
        reply,
        store.evenings().map((e) => e.id),
      );
    });

    app.delete<{ Params: { id: string } }>("/pictures/:id", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({ id: req.params.id }),
    }));
    app.delete("/pictures", { onRequest: withCode }, async () => ({ deleted: await store.delete() }));
    done();
  };
}
