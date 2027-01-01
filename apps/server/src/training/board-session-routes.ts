import {
  BOARD_PICTURE_BYTES,
  BOARD_PICTURE_SIDE,
  BOARD_REQUEST_BYTES,
  BoardMarksSchema,
  BoardSessionIdSchema,
  BoardTimesSchema,
  unpackBoardPicture,
  type BoardPicture,
} from "@knurl/protocol/board-session";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { clearCookie, giveCookie } from "./cookie";
import { cleanJpeg } from "./jpeg";
import type { TrainingStore } from "./training-store";

const DAY = 24 * 3_600_000;
/** What the owner can choose for a link. */
const MOST_SESSIONS = 500;
const MOST_DAYS = 90;
/** What a phone chooses as its key: 32 random bytes. */
const KEY = /^[\w-]{43}$/;
/** The double ring is about 60% of the square. From the side it's less high, but as wide. */
const BOARD_PART = 0.4;

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
interface Routes {
  store: TrainingStore;
  now: () => number;
  /** With the owner's code. */
  withCode: Guard;
  /** So many questions in a minute from one address. */
  mayAsk: Guard;
  /** With a phone's own key, and with one that was stopped. */
  withKey: Guard;
  withAnyKey: Guard;
  phoneOf: (req: FastifyRequest) => number;
  credential: (req: FastifyRequest, scheme: string) => string | null;
  /** The limits of a day for a phone, a home and everybody: whether there is room, and what came in. */
  limits: {
    newPhone: (req: FastifyRequest, reply: FastifyReply) => boolean;
    cameIn: (req: FastifyRequest) => void;
    mayUpload: Guard;
    uploaded: (req: FastifyRequest, bytes: number) => void;
  };
}

/** Whether the board is about as large in it as in the square that the page cuts out. */
function isAroundBoard(board: NonNullable<BoardPicture["board"]>, side: number): boolean {
  const [top, bottom, left, right] = board;
  const between = (a = top!, b = bottom!) => Math.hypot(a.x - b.x, a.y - b.y);
  return Math.max(between(), between(left, right)) >= BOARD_PART * side;
}

/**
 * What a page needs for a board session, see board-sessions.ts. `Authorization: Link …` only begins one. After that it is
 * the phone's own key.
 */
export function boardSessionRoutes(app: FastifyInstance, o: Routes): void {
  const { store, now, phoneOf, limits } = o;
  const { sessions } = store;
  const NO_LINK = { error: "This link doesn't work any more" };
  const withLink: Guard = async (req, reply) => {
    await o.mayAsk(req, reply);
    if (!reply.sent && o.credential(req, "Link") === null) return reply.code(401).send({ error: "It takes a link" });
  };

  /** One at a time. `sessions`: how many it is for, and `until`: when it ends. */
  app.post<{ Body: unknown }>("/darts-link", { onRequest: o.withCode }, (req, reply) => {
    const { sessions: most, until } = (req.body ?? {}) as { sessions?: unknown; until?: unknown };
    const isRight =
      Number.isInteger(most) && Number(most) >= 1 && Number(most) <= MOST_SESSIONS && Number.isInteger(until);
    if (!isRight || Number(until) <= now() || Number(until) > now() + (MOST_DAYS + 1) * DAY)
      return reply.code(400).send({ error: "It takes a number of sessions, and until when" });
    const link = sessions.makeLink(Number(most), Number(until));
    return link ? reply.code(201).send(link) : reply.code(409).send({ error: "There is a link already" });
  });
  app.delete("/darts-link", { onRequest: o.withCode }, (_req, reply) =>
    sessions.stopLink() ? reply.code(204).send() : reply.code(404).send({ error: "There is no link" }),
  );

  // Looking at it begins nothing: some apps open a link by themselves.
  app.get("/sessions/open", { onRequest: withLink }, (req, reply) =>
    sessions.opens(o.credential(req, "Link")!) ? reply.code(204).send() : reply.code(410).send(NO_LINK),
  );
  /** After a yes. The phone chose the key and the session itself, so it can ask again when the answer got lost. */
  app.post<{ Body: unknown }>("/sessions", { onRequest: withLink }, async (req, reply) => {
    const { key, session, before } = (req.body ?? {}) as Record<"key" | "session" | "before", unknown>;
    const id = BoardSessionIdSchema.safeParse(session);
    if (typeof key !== "string" || !KEY.test(key) || !id.success || typeof before !== "boolean")
      return reply.code(400).send({ error: "It takes a key and a session that the phone chose, and before" });
    const storage = await store.storage(true);
    if (storage !== "ok") return reply.code(507).send({ error: "No room for more", storage });
    if (store.known(key) === null && !limits.newPhone(req, reply)) return reply;
    const begun = sessions.begin(o.credential(req, "Link")!, key, { id: id.data, before });
    if (begun === "closed") return reply.code(410).send(NO_LINK);
    if (begun === "no") return reply.code(403).send({ error: "The owner of this server decides about this phone" });
    if (begun === "taken") return reply.code(409).send({ error: "Choose another session" });
    if (begun === "enough")
      return reply
        .code(429)
        .header("retry-after", String(DAY / 1000))
        .send({ error: "Enough sessions for today" });
    const { isNew, ...rest } = begun;
    if (isNew) limits.cameIn(req);
    giveCookie(reply, key);
    return reply.code(201).send(rest);
  });

  /**
   * What this phone sent, for a page that was closed and goes on, and for deleting it. No session is ever in an address: those
   * are in the server's log, with a part of the network address.
   */
  app.get("/sessions", { onRequest: o.withAnyKey }, (req, reply) =>
    reply.send({ sessions: sessions.of(phoneOf(req)), deletes: store.deletesOf(phoneOf(req)) }),
  );
  app.post<{ Body: unknown }>(
    "/sessions/pictures",
    { onRequest: limits.mayUpload, bodyLimit: BOARD_REQUEST_BYTES },
    async (req, reply) => {
      const from = now();
      const picture = Buffer.isBuffer(req.body) ? unpackBoardPicture(req.body) : null;
      const jpeg = picture && cleanJpeg(picture.jpeg);
      if (
        !jpeg ||
        jpeg.width !== jpeg.height ||
        jpeg.width > BOARD_PICTURE_SIDE ||
        jpeg.data.length > BOARD_PICTURE_BYTES
      )
        return reply.code(400).send({ error: "Not a square picture of a board" });
      const { info } = picture;
      // In a photo a person can have put the square. Then the owner looks whether that is a board.
      if (info.board ? !isAroundBoard(info.board, jpeg.width) : !info.place.startsWith("photo-"))
        return reply.code(400).send({ error: "It takes only the square around the board" });
      const phone = phoneOf(req);
      const saved = await sessions.save(phone, info, jpeg, from);
      const deletes = store.deletesOf(phone);
      if (saved === "gone") return reply.code(410).send({ error: "This session is over", deletes });
      if (saved === "deleted") return reply.code(410).send({ error: "Deleted", deletes });
      if (saved === "enough") return reply.code(413).send({ error: "Enough for one session", deletes });
      if (saved !== "saved") return reply.code(507).send({ error: "No room for more", storage: saved });
      limits.uploaded(req, jpeg.data.length);
      giveCookie(reply, o.credential(req, "Bearer")!, info.age);
      return reply.code(201).send({ deletes });
    },
  );
  app.post<{ Body: unknown }>("/sessions/marks", { onRequest: o.withKey }, (req, reply) => {
    const marks = BoardMarksSchema.safeParse(req.body);
    if (!marks.success) return reply.code(400).send({ error: "Not the marks of a turn" });
    const saved = sessions.mark(phoneOf(req), marks.data);
    return saved === "saved" ? reply.code(204).send() : reply.code(410).send({ error: "This session is over" });
  });
  app.post<{ Body: unknown }>("/sessions/times", { onRequest: o.withKey }, (req, reply) => {
    const times = BoardTimesSchema.safeParse(req.body);
    if (!times.success) return reply.code(400).send({ error: "Not how long each part took" });
    return sessions.took(phoneOf(req), times.data)
      ? reply.code(204).send()
      : reply.code(410).send({ error: "This session is over" });
  });
  /** Also of a session that is over, after the link was stopped, and with the key of a phone that was stopped. */
  app.post<{ Body: unknown }>("/sessions/delete", { onRequest: o.withAnyKey }, async (req, reply) => {
    const id = BoardSessionIdSchema.safeParse((req.body as { session?: unknown } | null | undefined)?.session);
    const phone = phoneOf(req);
    const deleted = id.success ? await sessions.remove(id.data, phone) : null;
    if (deleted === null) return reply.code(404).send({ error: "Session not found" });
    if (!store.left(phone).server) clearCookie(reply);
    return reply.send({ deleted });
  });
}
