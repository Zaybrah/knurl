import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import { toSnapshot, RoomCodeSchema } from "@knurl/protocol";
import { gameState, playerStats } from "@knurl/rules";
import Fastify, { type FastifyServerOptions } from "fastify";
import { CLOSE, Hub } from "./hub";
import { summarisePlayer } from "./stats";
import type { Store } from "./store";

export interface AppOptions {
  store: Store;
  publicDir?: string | undefined;
  logger?: FastifyServerOptions["logger"];
  /** How long a socket may stay open without sending hello. */
  helloTimeoutMs?: number;
}

export async function buildApp({ store, publicDir, logger = false, helloTimeoutMs = 10_000 }: AppOptions) {
  const app = Fastify({ logger, trustProxy: true });
  const hub = new Hub(store);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  app.get("/healthz", (_req, reply) => {
    try {
      store.ping();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  app.post("/api/rooms", (_req, reply) => reply.code(201).send({ code: hub.createRoom() }));

  app.get<{ Params: { code: string } }>("/api/rooms/:code", (req, reply) => {
    const code = RoomCodeSchema.safeParse(req.params.code);
    const info = code.success ? hub.roomInfo(code.data) : undefined;
    if (!code.success || !info) return reply.code(404).send({ error: "Room not found" });
    return { code: code.data, members: info.members, game: info.game ? toSnapshot(info.game.id, info.game.log) : null };
  });

  app.get<{ Params: { code: string } }>("/api/rooms/:code/games", (req, reply) => {
    const code = RoomCodeSchema.safeParse(req.params.code);
    if (!code.success || !store.roomExists(code.data)) return reply.code(404).send({ error: "Room not found" });
    return {
      games: store.roomGames(code.data).map((g) => ({
        id: g.id,
        kind: g.log.config.kind,
        players: g.log.config.players,
        status: g.status,
        winner: g.winner,
        createdAt: g.createdAt,
        updatedAt: g.updatedAt,
      })),
    };
  });

  app.get<{ Params: { id: string } }>("/api/games/:id", (req, reply) => {
    const g = store.getGame(req.params.id);
    if (!g) return reply.code(404).send({ error: "Game not found" });
    return { game: toSnapshot(g.id, g.log), status: g.status, stats: playerStats(gameState(g.log)) };
  });

  app.get<{ Params: { name: string } }>("/api/players/:name/stats", (req) => {
    const name = req.params.name.trim();
    return summarisePlayer(name, store.playerGames(name));
  });

  app.register((scope, _opts, done) => {
    scope.get("/ws", { websocket: true }, (socket) => {
      const session = hub.open({
        send: (m) => {
          if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
        },
        close: (code, reason) => socket.close(code, reason),
      });
      const timer = setTimeout(() => {
        if (!session.joined) socket.close(CLOSE.helloTimeout, "hello expected");
      }, helloTimeoutMs);
      socket.on("message", (data: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        try {
          session.message(data.toString("utf8"));
        } catch (err) {
          app.log.error({ err }, "failed to handle message");
          socket.close(1011, "internal error");
        }
      });
      socket.on("close", () => {
        clearTimeout(timer);
        session.close();
      });
    });
    done();
  });

  if (publicDir) {
    await app.register(fastifyStatic, { root: publicDir, wildcard: false });
    // Client-side routes such as /r/K7QP2M/remote get the app shell.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/") && !req.url.startsWith("/ws")) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not found" });
    });
  }

  return app;
}
