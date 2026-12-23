import {
  TRAINING_CONTENT_TYPE,
  TRAINING_PICTURE_SIDE,
  TRAINING_REQUEST_BYTES,
  unpackPicture,
} from "@knurl/protocol/training";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { addressKey } from "../address";
import { cleanJpeg } from "./jpeg";
import type { TrainingStore } from "./training-store";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WRONG_CODES_PER_MINUTE = 5;
const PICTURES_PER_MINUTE = 30;
const PICTURES_PER_DAY = 1500;
/** A phone that was offline can send its pictures for this long. */
const MAX_AGE_MS = 2 * DAY;

interface TrainingRoutes {
  store: TrainingStore;
  /** Whether this game was played in this room. */
  isGameOf: (room: string, game: string) => boolean;
  now: () => number;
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
 * /api/training: pictures from the phones that the owner of this server let in. Two ways in, both in a header and never
 * in an address, because addresses end up in logs and in the browser's history:
 *
 * - `Authorization: Code …`, the private code: everything.
 * - `Authorization: Bearer …`, a phone's own key: send pictures, and delete that phone's.
 */
export function trainingRoutes({ store, isGameOf, now }: TrainingRoutes) {
  const wrongCodes = counter(MINUTE, now);
  const perMinute = counter(MINUTE, now);
  const perDay = counter(DAY, now);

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
  /** The phone's deletes when it started sending. */
  const deletions = new WeakMap<FastifyRequest, number>();
  const withKey = async (req: FastifyRequest, reply: FastifyReply) => {
    const key = credential(req, "Bearer");
    const phone = key === null ? null : store.phoneOf(key);
    if (phone === null) return reply.code(401).send({ error: "This phone may not send pictures" });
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
    app.addContentTypeParser(TRAINING_CONTENT_TYPE, { parseAs: "buffer" }, (_req, body, parsed) => parsed(null, body));

    // Before the picture itself is read, so that nobody else can make the server take one in.
    const mayUpload = async (req: FastifyRequest, reply: FastifyReply) => {
      await withKey(req, reply);
      if (reply.sent) return;
      const phone = phoneOf(req);
      if (perDay.count(phone) >= PICTURES_PER_DAY)
        return tooMany(reply, perDay.left(phone), "Enough pictures for today");
      if (perMinute.count(phone) >= PICTURES_PER_MINUTE)
        return tooMany(reply, perMinute.left(phone), "Too many pictures at once");
      perMinute.add(phone);
      deletions.set(req, store.deletionsOf(phone));
    };
    app.post<{ Body: unknown }>(
      "/pictures",
      { onRequest: mayUpload, bodyLimit: TRAINING_REQUEST_BYTES },
      async (req, reply) => {
        const picture = Buffer.isBuffer(req.body) ? unpackPicture(req.body) : null;
        const jpeg = picture && cleanJpeg(picture.jpeg);
        if (!jpeg || Math.max(jpeg.width, jpeg.height) > TRAINING_PICTURE_SIDE)
          return reply.code(400).send({ error: "Not a training picture" });
        const { info } = picture;
        if (info.age > MAX_AGE_MS || !isGameOf(info.room, info.game))
          return reply.code(410).send({ error: "That game is gone" });
        const saved = await store.save(phoneOf(req), info, jpeg, deletions.get(req)!);
        if (saved === "deleted") return reply.code(410).send({ error: "Deleted while it was being sent" });
        if (saved !== "saved") return reply.code(507).send({ error: "No room for more pictures", storage: saved });
        perDay.add(phoneOf(req));
        return reply.code(201).send({});
      },
    );

    app.get("/phone", { onRequest: withKey }, async (req) => {
      const me = store.phones().find((p) => p.id === phoneOf(req))!;
      return { id: me.id, pictures: me.pictures, storage: await store.storage() };
    });
    app.delete("/phone", { onRequest: withKey }, (req, reply) => {
      store.removePhone(phoneOf(req));
      return reply.code(204).send();
    });
    app.delete("/phone/pictures", { onRequest: withKey }, async (req) => ({
      deleted: await store.delete({ phone: phoneOf(req) }),
    }));

    app.get("/", { onRequest: withCode }, async () => ({
      ...store.usage(),
      storage: await store.storage(),
      evenings: store.evenings(),
      phones: store.phones(),
    }));
    app.post("/phones", { onRequest: withCode }, (_req, reply) => reply.code(201).send(store.addPhone()));
    app.delete<{ Params: { id: string } }>("/phones/:id", { onRequest: withCode }, (req, reply) =>
      store.removePhone(Number(req.params.id))
        ? reply.code(204).send()
        : reply.code(404).send({ error: "Phone not found" }),
    );
    app.delete<{ Params: { id: string } }>("/phones/:id/pictures", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({ phone: Number(req.params.id) }),
    }));
    app.patch<{ Params: { id: string }; Body: unknown }>("/evenings/:id", { onRequest: withCode }, (req, reply) => {
      const testOnly = (req.body as { testOnly?: unknown } | null | undefined)?.testOnly;
      if (typeof testOnly !== "boolean") return reply.code(400).send({ error: "testOnly must be true or false" });
      return store.setTestOnly(req.params.id, testOnly)
        ? reply.code(204).send()
        : reply.code(404).send({ error: "Evening not found" });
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
    app.delete<{ Params: { id: string } }>("/pictures/:id", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({ id: req.params.id }),
    }));
    app.delete("/pictures", { onRequest: withCode }, async () => ({ deleted: await store.delete() }));
    done();
  };
}
