import {
  AtBoardSchema,
  JoinMatchSchema,
  LookAtMatchSchema,
  MakeMatchSchema,
  OwnMatchSchema,
  TakeOutSchema,
} from "@knurl/protocol";
import type { FastifyError, FastifyPluginCallback, FastifyReply, FastifyRequest } from "fastify";
import { randomRoomCode, type Hub } from "./hub";
import type { JoinGate } from "./join-limit";
import { keyId } from "./matches";
import type { Store } from "./store";

/** As much of one as this needs. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

interface MatchRouteOptions {
  store: Store;
  hub: Hub;
  /** False, and a 429 sent, when this address made too many rooms or asked too much. */
  mayMakeRoom: (req: FastifyRequest, reply: FastifyReply) => boolean;
  mayAsk: (req: FastifyRequest, reply: FastifyReply) => boolean;
  gate: (req: FastifyRequest) => Pick<JoinGate, "allowsKey" | "wrongKey">;
}

/**
 * Making, joining and leaving a match between two homes. Codes, keys and links are only in the body, never in an address,
 * and no answer says anything about the first home's own room.
 */
export const matchRoutes: FastifyPluginCallback<MatchRouteOptions> = (app, o, done) => {
  const { store, hub } = o;
  const { matches } = store;
  const refuse = (reply: FastifyReply, code: number, error: string, reason?: string) =>
    reply.code(code).send({ error, ...(reason && { reason }) });
  // What goes wrong here is about the database: that is for the log of the server.
  app.setErrorHandler<FastifyError>((err, req, reply) => {
    if ((err.statusCode ?? 500) < 500) return reply.send(err);
    req.log.error({ err }, "a request about a match failed");
    return refuse(reply, 500, "The server couldn't do that");
  });
  const isPlaying = (room: string) => store.currentGame(room)?.status === "active";
  const PLAYING = "You can do this between games";
  const ONLY_THROWS = "This phone can only throw in this match.";

  /** Only wrong keys and links are limited. A right one works always: others at that address may have tried wrong ones. */
  const wrong = (req: FastifyRequest, reply: FastifyReply) => {
    const gate = o.gate(req);
    if (!gate.allowsKey())
      return refuse(reply.header("retry-after", "60"), 429, "Too many wrong tries; try again in a minute");
    gate.wrongKey();
    return refuse(reply, 404, "No such match");
  };
  /** Only answers with something that fits: null, and a 400 sent, otherwise. */
  const bodyOf = <T>(schema: Schema<T>, req: FastifyRequest, reply: FastifyReply): T | null => {
    const parsed = schema.safeParse(req.body);
    if (parsed.success) return parsed.data;
    void refuse(reply, 400, "That isn't complete");
    return null;
  };

  app.post("/", (req, reply) => {
    if (!o.mayMakeRoom(req, reply)) return reply;
    const body = bodyOf(MakeMatchSchema, req, reply);
    if (!body) return reply;
    const { home, name, stays } = body;
    if (!store.roomExists(home)) return refuse(reply, 404, "Room not found");
    if (isPlaying(home)) return refuse(reply, 409, PLAYING, "playing");
    const open = matches.openAt(home);
    if (open) {
      const link = matches.newLink(open.room, name);
      const key = link && matches.addKey(open.room, 1);
      if (!key) return refuse(reply, 409, "This room has a match already", "joined");
      if (!stays) matches.goThere(home);
      hub.boardsChanged(open.room);
      hub.moveDevices(home);
      if (!stays) hub.isBack(open.room);
      return reply.code(201).send({ room: open.room, key, link });
    }
    for (;;) {
      const room = randomRoomCode();
      const made = matches.create(home, room, name);
      if (made === "taken") continue;
      if (!made) return refuse(reply, 409, "This room can't have a match", "not-here");
      hub.moveDevices(home);
      return reply.code(201).send({ room, ...made });
    }
  });

  app.post("/look", (req, reply) => {
    if (!o.mayAsk(req, reply)) return reply;
    const body = bodyOf(LookAtMatchSchema, req, reply);
    if (!body) return reply;
    if (!matches.isLink(body.room, body.link)) return wrong(req, reply);
    const [first, second] = matches.boards(body.room)!;
    const joined = second!.name !== "";
    return { name: first!.name, ...(joined && { other: second!.name }), joined, closed: matches.isClosed(body.room) };
  });

  app.post("/join", (req, reply) => {
    if (!o.mayAsk(req, reply)) return reply;
    const body = bodyOf(JoinMatchSchema, req, reply);
    if (!body) return reply;
    const { room, link, name, leaves } = body;
    // Both homes can have made a match for each other. This one is played, so nobody waits in the other one any more.
    const joined = matches.join(room, link, name, leaves);
    if (joined === null)
      return matches.isLink(room, link) ? refuse(reply, 410, "The match room is closed", "closed") : wrong(req, reply);
    if (joined === "joined") return refuse(reply, 409, "Somebody has joined already", "joined");
    if (joined === "same-name") return refuse(reply, 409, "The other board has that name already", "same-name");
    if (joined.left) hub.closeMatch(leaves!.room);
    hub.boardsChanged(room);
    return { key: joined.key };
  });

  /** For a device at one of the boards. Null, and an answer sent, when it isn't, or during a game unless `always`. */
  const atBoard = (
    req: FastifyRequest,
    reply: FastifyReply,
    always = false,
  ): { room: string; isGuest: boolean; board: number } | null => {
    if (!o.mayAsk(req, reply)) return null;
    const body = bodyOf(AtBoardSchema, req, reply);
    if (!body) return null;
    const board = matches.boardOf(body.room, body.key);
    if (board === undefined) void wrong(req, reply);
    else if (!always && isPlaying(body.room)) void refuse(reply, 409, PLAYING, "playing");
    else return { room: body.room, isGuest: matches.isWhose(keyId(body.key)) !== "theirs", board };
    return null;
  };

  /** What the page about the match shows on a device there. */
  app.post("/at", (req, reply) => {
    const at = atBoard(req, reply, true);
    if (!at) return reply;
    const [first, second] = matches.boards(at.room)!;
    const names = [first!.name, second!.name || null];
    const letIn = at.isGuest ? undefined : matches.guest(at.room);
    const playing = isPlaying(at.room);
    return { board: at.board, names, playing, ...(at.isGuest && { guest: true }), ...(letIn && { letIn }) };
  });

  app.post("/out", (req, reply) => {
    const at = atBoard(req, reply, true);
    if (!at) return reply;
    if (at.isGuest) return refuse(reply, 403, ONLY_THROWS);
    const body = bodyOf(TakeOutSchema, req, reply);
    if (!body) return reply;
    return { is: hub.takeGuestOut(at.room, at.board, body.guest) };
  });

  app.post("/home", (req, reply) => {
    const at = atBoard(req, reply);
    if (!at) return reply;
    if (at.board !== 1) return refuse(reply, 403, "Only the home that made the match can do this");
    matches.goHome(at.room);
    hub.moveDevices(at.room);
    return reply.code(204).send();
  });

  /** For the page about it in the own room. Whoever has the code of that room can go to the match too. */
  app.post("/own", (req, reply) => {
    if (!o.mayAsk(req, reply)) return reply;
    const body = bodyOf(OwnMatchSchema, req, reply);
    if (!body) return reply;
    const match = matches.openAt(body.home);
    return match ? { room: match.room, names: match.names } : {};
  });

  app.post("/back", (req, reply) => {
    if (!o.mayAsk(req, reply)) return reply;
    const body = bodyOf(OwnMatchSchema, req, reply);
    if (!body) return reply;
    if (isPlaying(body.home)) return refuse(reply, 409, PLAYING, "playing");
    const match = matches.goThere(body.home);
    if (!match) return refuse(reply, 404, "No such match");
    hub.moveDevices(body.home);
    hub.isBack(match);
    return reply.code(204).send();
  });

  app.post("/stop", (req, reply) => {
    const at = atBoard(req, reply);
    if (!at) return reply;
    if (at.isGuest) return refuse(reply, 403, ONLY_THROWS);
    matches.close(at.room);
    hub.closeMatch(at.room);
    return reply.code(204).send();
  });

  done();
};
