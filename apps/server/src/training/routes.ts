import {
  TRAINING_CONTENT_TYPE,
  TRAINING_PICTURE_SIDE,
  TRAINING_REQUEST_BYTES,
  TOLD_HEADER,
  toldBy,
  toldInHeader,
  unpackPicture,
  type TrainingPicture,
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
import { addressKey, homeKey } from "../address";
import type { Hub } from "../hub";
import { boardSessionRoutes } from "./board-session-routes";
import { clearCookie, giveCookie, isOwnPage, keyInCookie } from "./cookie";
import { exportEntries, USES } from "./export";
import { cleanJpeg } from "./jpeg";
import type { EveningInfo, Saved, TrainingStore, VisitorBytes } from "./training-store";
import { zip, ZIP_MAX_BYTES, ZIP_MAX_ENTRIES } from "./zip";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WRONG_CODES_PER_MINUTE = 5;
const PICTURES_PER_MINUTE = 30;
const PICTURES_PER_DAY = 1500;
/** Two a minute while it plays, and more after it was offline. */
const LOGS_PER_MINUTE = 30;
const LOGS_PER_DAY = 3000;
const ASKS_PER_MINUTE = 20;
/** What a phone chooses as its key: 32 random bytes. */
const KEY = /^[\w-]{43}$/;
/** A whole evening of one phone was 105 MB. */
const VISITOR_BYTES_PER_DAY: VisitorBytes = { phone: 250e6, address: 400e6, all: 600e6 };
/** Pictures and logs, from one address. */
const VISITOR_FILES_PER_MINUTE = 60;
/** Phones that a visitor turns on, in a day. */
const NEW_VISITORS_PER_DAY = { address: 5, all: 50 } as const;
/**
 * What a visitor's phone may ask about itself in a minute, and how often it may stop or delete. Everybody can have such a key,
 * and games wait for each answer. Deleting has a limit of its own, and none per address: then nobody else can use it up.
 */
const VISITOR_ASKS_PER_MINUTE = { ask: 20, delete: 10 } as const;
/** A large one of the owner's phone is 220 KB. */
const VISITOR_PICTURE_BYTES = 600_000;
/**
 * The page cuts out the square around the board, and then the double ring is 58% of it, or more at an edge. In a picture of
 * the whole view it's mostly much smaller. Lower than 58%, for a board that is seen from the side.
 */
const VISITOR_BOARD_PART = 0.45;
/** A phone that was offline can send what it has for this long. */
const MAX_AGE_MS = 2 * DAY;
/** A download is asked for with the code, and then fetched by the browser itself, which can't send it along. */
const LINK_MS = MINUTE;

interface TrainingRoutes {
  store: TrainingStore;
  now: () => number;
  hub: Pick<Hub, "turnTestEvening" | "isCamera">;
  /** Visitors may send too. */
  asks: boolean;
  /** See TrainingOptions. */
  ai?: string | undefined;
  perDay?: VisitorBytes | undefined;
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
    add: (key: string | number, n = 1) => {
      const w = current(key);
      if (w) w.count += n;
      else {
        for (const [k, old] of windows) if (now() - old.since >= windowMs) windows.delete(k);
        windows.set(key, { count: n, since: now() });
      }
    },
  };
}

/** Whether the board is as large in the picture as in the square that the page cuts out. */
function isAroundBoard(board: TrainingPicture["board"], { width, height }: { width: number; height: number }): boolean {
  if (!board || width !== height) return false;
  const [top, bottom, left, right] = board;
  const between = (a = top!, b = bottom!) => Math.hypot(a.x - b.x, a.y - b.y);
  return Math.max(between(), between(left, right)) >= VISITOR_BOARD_PART * width;
}

/**
 * /api/training: pictures and camera logs from the phones that the owner of this server let in, and from visitors when he
 * asks for those. The ways in are in a header and never in an address, because addresses end up in logs and in the
 * browser's history:
 *
 * - `Authorization: Code …`, the private code: everything.
 * - `Authorization: Bearer …`, a phone's own key: send pictures and logs, delete that phone's, and start or end a test
 *   evening. After it was stopped or removed: only ask what is left of it, and delete that.
 * - `Authorization: Link …`, what is behind the # of a link: turn on one phone, once.
 *
 * A visitor's phone needs nothing to be let in, only to be a camera in a room. The cookie is no way in: see cookie.ts.
 */
export function trainingRoutes({ store, now, hub, asks, ai, perDay = VISITOR_BYTES_PER_DAY }: TrainingRoutes) {
  const wrongCodes = counter(MINUTE, now);
  const asked = counter(MINUTE, now);
  const visitors = { files: counter(MINUTE, now), bytes: counter(DAY, now), phones: counter(DAY, now) };
  /** For the limit of everybody together. No address is this. */
  const ALL = "all";
  const visitorAsks = { ask: counter(MINUTE, now), delete: counter(MINUTE, now) };
  const limits = {
    pictures: { minute: counter(MINUTE, now), day: counter(DAY, now), of: [PICTURES_PER_MINUTE, PICTURES_PER_DAY] },
    logs: { minute: counter(MINUTE, now), day: counter(DAY, now), of: [LOGS_PER_MINUTE, LOGS_PER_DAY] },
  } as const;
  /** Downloads that were asked for and not fetched yet: of one evening, or of everything. */
  const links = new Map<string, { evening: string | undefined; visitors: boolean; until: number }>();
  /** `?whose=visitors`, for everything at once. Without it that is everything from the owner's phones. */
  const isOfVisitors = (req: FastifyRequest) => (req.query as { whose?: unknown }).whose === "visitors";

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
  /** The same, for everything but sending: that has limits of its own. */
  const inTurn =
    (who: typeof withKey, to: keyof typeof visitorAsks) => async (req: FastifyRequest, reply: FastifyReply) => {
      await who(req, reply);
      if (reply.sent || !store.isVisitor(phoneOf(req))) return;
      const asked = visitorAsks[to];
      if (asked.count(phoneOf(req)) >= VISITOR_ASKS_PER_MINUTE[to])
        return tooMany(reply, asked.left(phoneOf(req)), "Too many at once; try again later");
      asked.add(phoneOf(req));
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

    /** Of what comes from others: not too much at once, nor in a day. Otherwise it says so. */
    const hasRoomToday = (req: FastifyRequest, reply: FastifyReply): boolean => {
      const [address, home] = [addressKey(req.ip), homeKey(req.ip)];
      const { files, bytes } = visitors;
      if (files.count(address) >= VISITOR_FILES_PER_MINUTE) {
        void tooMany(reply, files.left(address), "Too much at once");
        return false;
      }
      for (const [whose, most] of [
        [phoneOf(req), perDay.phone],
        [home, perDay.address],
        [ALL, perDay.all],
      ] as const)
        if (bytes.count(whose) >= most) {
          void tooMany(reply, bytes.left(whose), "Enough for today");
          return false;
        }
      files.add(address);
      return true;
    };
    const cameToday = (req: FastifyRequest, size: number) => {
      for (const whose of [phoneOf(req), homeKey(req.ip), ALL]) visitors.bytes.add(whose, size);
    };
    const mayBeNew = (req: FastifyRequest, reply: FastifyReply): boolean => {
      for (const [whose, most] of [
        [homeKey(req.ip), NEW_VISITORS_PER_DAY.address],
        [ALL, NEW_VISITORS_PER_DAY.all],
      ] as const)
        if (visitors.phones.count(whose) >= most) {
          void tooMany(reply, visitors.phones.left(whose), "Enough new phones for today");
          return false;
        }
      return true;
    };
    const isNewToday = (req: FastifyRequest) => {
      for (const whose of [homeKey(req.ip), ALL]) visitors.phones.add(whose);
    };

    // Before the file itself is read, so that nobody else can make the server take one in.
    const mayUpload = (what: keyof typeof limits) => async (req: FastifyRequest, reply: FastifyReply) => {
      await withKey(req, reply);
      if (reply.sent) return;
      const phone = phoneOf(req);
      if (store.isVisitor(phone)) {
        if (!asks) return reply.code(403).send({ error: "This server takes nothing from visitors now" });
        if (!hasRoomToday(req, reply)) return;
      }
      const { minute, day, of } = limits[what];
      if (day.count(phone) >= of[1]) return tooMany(reply, day.left(phone), `Enough ${what} for today`);
      if (minute.count(phone) >= of[0]) return tooMany(reply, minute.left(phone), `Too many ${what} at once`);
      minute.add(phone);
      from.set(req, now());
    };
    const toldWith = (req: FastifyRequest) => toldInHeader(req.headers[TOLD_HEADER]);
    const answer = (
      req: FastifyRequest,
      reply: FastifyReply,
      what: keyof typeof limits,
      saved: Saved,
      { age, size }: { age: number; size: number },
    ) => {
      // In every answer: from then on what the phone makes is from after its last delete.
      const deletes = store.deletesOf(phoneOf(req));
      if (saved === "gone") return reply.code(410).send({ error: "That game is gone", deletes });
      if (saved === "deleted") return reply.code(410).send({ error: "Deleted", deletes });
      if (saved === "enough") return reply.code(413).send({ error: "Enough log of this game", deletes });
      if (saved !== "saved") return reply.code(507).send({ error: "No room for more", storage: saved });
      limits[what].day.add(phoneOf(req));
      const { link, visitor } = store.known(credential(req, "Bearer")!) ?? {};
      if (visitor) cameToday(req, size);
      if (link || visitor) giveCookie(reply, credential(req, "Bearer")!, age);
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
        if (
          store.isVisitor(phoneOf(req)) &&
          (jpeg.data.length > VISITOR_PICTURE_BYTES || !isAroundBoard(info.board, jpeg))
        )
          return reply.code(400).send({ error: "From a visitor it takes only the square around the board" });
        const saved =
          info.age > MAX_AGE_MS ? "gone" : await store.save(phoneOf(req), info, jpeg, from.get(req)!, toldWith(req));
        return answer(req, reply, "pictures", saved, { age: info.age, size: jpeg.data.length });
      },
    );
    app.post<{ Body: unknown }>(
      "/logs",
      { onRequest: mayUpload("logs"), bodyLimit: TRAINING_LOG_REQUEST_BYTES },
      async (req, reply) => {
        const part = Buffer.isBuffer(req.body) ? unpackLog(req.body) : null;
        const told = toldWith(req);
        const log = part && cleanLog(Buffer.from(part.lines).toString(), store.mayNamePhone(phoneOf(req), told));
        if (!log) return reply.code(400).send({ error: "Not a camera log" });
        const { info } = part;
        const saved =
          info.age > MAX_AGE_MS ? "gone" : await store.saveLog(phoneOf(req), info, log, from.get(req)!, told);
        return answer(req, reply, "logs", saved, { age: info.age, size: part.lines.length });
      },
    );

    /** For every page that asks for a yes, or tells who sees the pictures. */
    app.get("/who-sees", (_req, reply) => reply.send({ ai: ai ?? null }));

    app.get("/phone", { onRequest: inTurn(withKey, "ask") }, async (req) => {
      const { id, pictures, lastLog, link, allows, visitor } = store.phones(phoneOf(req))[0]!;
      const deletes = store.deletesOf(id);
      const storage = await store.storage(visitor);
      return {
        id,
        pictures,
        lastLog,
        link,
        allows,
        ...(visitor && { visitor }),
        deletes,
        storage,
      };
    });
    app.patch<{ Body: unknown }>("/phone", { onRequest: inTurn(withKey, "ask") }, (req, reply) => {
      const allows = (req.body as { allows?: unknown } | null | undefined)?.allows;
      if (typeof allows !== "boolean") return reply.code(400).send({ error: "allows must be true or false" });
      return store.setAllows(phoneOf(req), allows)
        ? reply.code(204).send()
        : reply.code(409).send({ error: "This phone was turned on with the code" });
    });
    app.delete("/phone", { onRequest: inTurn(withKey, "delete") }, (req, reply) => {
      store.removePhone(phoneOf(req));
      return reply.code(204).send();
    });
    app.get("/phone/left", { onRequest: inTurn(withAnyKey, "ask") }, (req, reply) =>
      reply.send(store.left(phoneOf(req))),
    );
    app.delete("/phone/pictures", { onRequest: inTurn(withAnyKey, "delete") }, async (req, reply) => {
      const downloaded = store.wasDownloaded(phoneOf(req));
      const deleted = await store.delete({ phone: phoneOf(req) });
      clearCookie(reply);
      return reply.send({ deleted, downloaded, deletes: store.deletesOf(phoneOf(req)) });
    });

    const mayAsk = async (req: FastifyRequest, reply: FastifyReply) => {
      const address = addressKey(req.ip);
      if (asked.count(address) >= ASKS_PER_MINUTE)
        return tooMany(reply, asked.left(address), "Too many at once; try again later");
      asked.add(address);
    };
    const mayAskLink = async (req: FastifyRequest, reply: FastifyReply) => {
      await mayAsk(req, reply);
      if (reply.sent) return;
      if (credential(req, "Link") === null) return reply.code(401).send({ error: "It takes a link" });
    };
    const NO_LINK = { error: "This link doesn't work any more" };
    // Looking at the link doesn't use it up: some apps open one by themselves.
    app.get("/phones/link", { onRequest: mayAskLink }, (req, reply) =>
      store.linkWorks(credential(req, "Link")!) ? reply.code(204).send() : reply.code(410).send(NO_LINK),
    );
    app.post<{ Body: unknown }>("/phones/link", { onRequest: mayAskLink }, (req, reply) => {
      const { key, allows, told } = (req.body ?? {}) as Record<"key" | "allows" | "told", unknown>;
      if (typeof key !== "string" || !KEY.test(key) || typeof allows !== "boolean")
        return reply.code(400).send({ error: "It takes a key that the phone chose, and allows: true or false" });
      const phone = store.addPhoneByLink(credential(req, "Link")!, key, allows, toldBy(told));
      if (!phone) return reply.code(410).send(NO_LINK);
      giveCookie(reply, key);
      return reply.code(201).send(phone);
    });

    /** After a yes, and again in each room where the phone is the camera. */
    app.post<{ Body: unknown }>("/phones/visitor", { onRequest: mayAsk }, async (req, reply) => {
      if (!asks) return reply.code(404).send({ error: "This server doesn't ask visitors" });
      const { key, room, clientId, told } = (req.body ?? {}) as Record<"key" | "room" | "clientId" | "told", unknown>;
      if (typeof key !== "string" || !KEY.test(key) || typeof room !== "string" || typeof clientId !== "string")
        return reply.code(400).send({ error: "It takes a key that the phone chose, a room, and its clientId there" });
      if (!hub.isCamera(room.toUpperCase(), clientId))
        return reply.code(409).send({ error: "Only for a phone that is a camera in that room now" });
      const storage = await store.storage(true);
      if (storage !== "ok") return reply.code(507).send({ error: "No room for more", storage });
      if (store.known(key) === null && !mayBeNew(req, reply)) return reply;
      const added = store.addVisitor(key, room.toUpperCase(), toldBy(told));
      if (added === "no") return reply.code(403).send({ error: "The owner of this server decides about this phone" });
      if (added === "enough") return tooMany(reply, DAY / 1000, "Enough rooms for today");
      const { isNew, ...phone } = added;
      if (isNew) isNewToday(req);
      giveCookie(reply, key);
      return reply.code(201).send(phone);
    });
    /** The page has lost the phone's key, and gets it back from the cookie. `asks`: whether it can be turned on here. */
    app.post("/phone/again", { onRequest: mayAsk }, (req, reply) => {
      if (!isOwnPage(req)) return reply.code(403).send({ error: "Only for a page of this server" });
      const key = keyInCookie(req);
      const phone = key !== null && KEY.test(key) ? store.known(key) : null;
      if (key !== null && !phone) clearCookie(reply);
      return reply.send({ asks, ...(phone && { phone: { key, ...phone } }) });
    });

    app.post<{ Body: unknown }>("/test-evening", { onRequest: inTurn(withKey, "ask") }, (req, reply) => {
      // It changes the game for the whole room.
      if (store.isVisitor(phoneOf(req))) return reply.code(403).send({ error: "Not for a visitor's phone" });
      const { room, clientId, on } = (req.body ?? {}) as { room?: unknown; clientId?: unknown; on?: unknown };
      if (typeof room !== "string" || typeof clientId !== "string" || typeof on !== "boolean")
        return reply.code(400).send({ error: "It takes a room, this phone's clientId there, and on: true or false" });
      const done = hub.turnTestEvening(room.toUpperCase(), clientId, on);
      if (done === "not-there") return reply.code(403).send({ error: "Only for a phone that saves pictures there" });
      if (done === "playing") return reply.code(409).send({ error: "Only between games" });
      if (done === "failed") return reply.code(500).send({ error: "The server couldn't do that" });
      return reply.code(204).send();
    });

    const withKinds = (evenings: EveningInfo[]) =>
      Promise.all(
        evenings.map(async (e) => {
          const kinds = await store.phoneKinds(e);
          return { ...e, ...(kinds.length > 0 && { kinds }) };
        }),
      );
    app.get("/", { onRequest: withCode }, async () => {
      const phones = store.phones();
      const evenings = await withKinds(store.evenings(true));
      const dartsLink = store.sessions.link();
      const ofVisitors = phones.filter((p) => p.visitor);
      return {
        ...store.usage(),
        storage: await store.storage(),
        disk: await store.disk(),
        evenings: await withKinds(store.evenings()),
        gone: store.goneEvenings(),
        phones: phones.filter((p) => !p.visitor),
        link: store.link(),
        ai: ai ?? null,
        dartsLink: dartsLink && { ...dartsLink, ...store.sessions.progress() },
        dartsRoom: store.sessions.room(),
        // Apart, so that a script or a page from before this never takes one for the owner's.
        ...((asks || evenings.length + ofVisitors.length > 0) && {
          visitors: { ...store.usage(true), asks, evenings, phones: ofVisitors },
        }),
      };
    });
    /** `tries`: the page puts the new camera model in the link. Only to say so while it waits. */
    app.post<{ Body: unknown }>("/link", { onRequest: withCode }, (req, reply) =>
      reply.code(201).send(store.makeLink((req.body as { tries?: unknown } | null | undefined)?.tries === true)),
    );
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
      store.removePhone(Number(req.params.id), true)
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
      const { use: chosen, version } = (req.body ?? {}) as { use?: unknown; version?: unknown };
      const use = USES.find((u) => u === chosen);
      if (use) {
        const done = store.setUse(req.params.id, use, Number(version));
        if (done === "gone") return reply.code(404).send({ error: "Evening not found" });
        if (done === "changed") return reply.code(409).send({ error: "Something came in since you looked" });
        if (done === "fixed") return reply.code(403).send({ error: "Not with what its phones were used for" });
        return reply.code(204).send();
      }
      const testOnly = (req.body as { testOnly?: unknown } | null | undefined)?.testOnly;
      if (typeof testOnly !== "boolean") return reply.code(400).send({ error: "testOnly must be true or false" });
      const done = store.setTestOnly(req.params.id, testOnly);
      if (done === "gone") return reply.code(404).send({ error: "Evening not found" });
      if (done === "fixed") return reply.code(409).send({ error: "This was a test evening, or one of visitors" });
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
      const { pictures, logs, session, told: _, ...rest } = evening;
      return reply.send({
        ...rest,
        version: store.versionOf(evening.id),
        ...(session && { session: { before: session.before, marks: session.marks, times: session.times } }),
        /** The phones that have one. */
        logs: [...new Set(logs.map((l) => l.phone))],
        pictures: pictures.map(({ id, phone, game, turn, dart, why, takenAt, board }) => {
          const place = evening.session?.places[id];
          return { id, phone, game, turn, dart, why, takenAt, whole: board === null, ...(place && { place }) };
        }),
      });
    });
    app.get<{ Params: { id: string } }>("/pictures/:id", { onRequest: withCode }, async (req, reply) => {
      const file = await store.file(req.params.id);
      if (!file) return reply.code(404).send({ error: "Picture not found" });
      return reply.type("image/jpeg").header("x-content-type-options", "nosniff").send(file);
    });

    boardSessionRoutes(app, {
      ...{
        store,
        now,
        withCode,
        withPhone: withKey,
        tooMany,
        phoneOf,
        credential,
        counter: () => counter(MINUTE, now),
      },
      withKey: inTurn(withKey, "ask"),
      withAnyKey: inTurn(withAnyKey, "delete"),
    });

    const link = (evening?: string) => (req: FastifyRequest, reply: FastifyReply) => {
      const visitors = isOfVisitors(req);
      const { files, bytes } = store.sizeOf(evening, visitors);
      if (files === 0) return reply.code(404).send({ error: "Nothing to download" });
      if (bytes > ZIP_MAX_BYTES || files > ZIP_MAX_ENTRIES)
        return reply.code(413).send({ error: "Too much for one file; download the evenings one by one" });
      for (const [token, l] of links) if (now() > l.until) links.delete(token);
      const token = randomBytes(32).toString("base64url");
      links.set(token, { evening, visitors, until: now() + LINK_MS });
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
          store.startDownload(id);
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
        store.evenings(l.visitors).map((e) => e.id),
      );
    });

    app.delete<{ Params: { id: string } }>("/pictures/:id", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({ id: req.params.id }),
    }));
    app.delete("/pictures", { onRequest: withCode }, async (req) => ({
      deleted: await store.delete({}, isOfVisitors(req)),
    }));
    done();
  };
}
