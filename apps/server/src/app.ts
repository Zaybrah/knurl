import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import {
  CLIENT_ERROR_LIMITS,
  ClientErrorReportSchema,
  playerName,
  RoomCodeSchema,
  scrubPaths,
  toSnapshot,
} from "@knurl/protocol";
import { gameState, playerStats } from "@knurl/rules";
import Fastify, { type FastifyReply, type FastifyServerOptions } from "fastify";
import type { WebSocket } from "ws";
import { CLOSE, Hub, type HubOptions } from "./hub";
import { summarisePlayer } from "./stats";
import type { Store } from "./store";

export interface AppOptions {
  store: Store;
  publicDir?: string | undefined;
  logger?: FastifyServerOptions["logger"];
  /** Trust X-Forwarded-* headers: true, false, or the number of reverse-proxy hops (default 1). */
  trustProxy?: boolean | number;
  /** How long a socket may stay open without sending hello. */
  helloTimeoutMs?: number;
  /** Ping interval; sockets that miss a pong are dropped at the next ping. */
  heartbeatMs?: number;
  /** Rooms a single IP address may create per minute. */
  roomsPerMinute?: number;
  /** Client error reports a single IP address may send per minute. */
  clientErrorsPerMinute?: number;
  /** Rooms unused for this long are deleted with their games; 0 keeps them forever. */
  roomTtlMs?: number;
  hub?: HubOptions;
}

const MINUTE = 60_000;
/** Client error reports logged per minute from everyone together, so a broken release cannot flood the log. */
const CLIENT_ERRORS_PER_MINUTE_TOTAL = 60;
const HOUR = 60 * MINUTE;

export async function buildApp(o: AppOptions) {
  const { store, publicDir, logger = false, helloTimeoutMs = 10_000, heartbeatMs = 30_000 } = o;
  const roomsPerMinute = o.roomsPerMinute ?? 10;
  const clientErrorsPerMinute = o.clientErrorsPerMinute ?? 10;
  const roomTtlMs = o.roomTtlMs ?? 30 * 24 * HOUR;
  const trust = o.trustProxy ?? 1;
  // A hop count trusts only the nearest proxies, so the client's own address is the one the last
  // trusted proxy appended to X-Forwarded-For, not a value the client wrote itself.
  const app = Fastify({ logger, trustProxy: typeof trust === "number" ? (_addr, hop) => hop < trust : trust });
  const hub = new Hub(store, o.hub);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  // Heartbeat: half-open sockets (phones that slept or left the Wi-Fi) would otherwise stay
  // listed as members and count towards the room limit.
  const alive = new Map<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const [socket, ok] of alive) {
      if (!ok) {
        socket.terminate();
        alive.delete(socket);
        continue;
      }
      alive.set(socket, false);
      socket.ping();
    }
  }, heartbeatMs);

  // Room creation limit per IP, in fixed one-minute windows.
  const created = new Map<string, { count: number; since: number }>();
  const cleanup = () => {
    const t = Date.now();
    for (const [ip, w] of created) if (t - w.since >= MINUTE) created.delete(ip);
    for (const [ip, w] of reported) if (t - w.since >= MINUTE) reported.delete(ip);
    if (roomTtlMs > 0) {
      const removed = store.deleteIdleRooms(t - roomTtlMs, hub.liveRooms());
      if (removed > 0) app.log.info(`deleted ${removed} idle rooms`);
    }
  };
  const janitor = setInterval(cleanup, HOUR);
  app.addHook("onReady", (done) => {
    cleanup();
    done();
  });
  app.addHook("onClose", (_app, done) => {
    clearInterval(heartbeat);
    clearInterval(janitor);
    done();
  });

  // Health checks run every few seconds; keep them out of the info log.
  app.get("/healthz", { logLevel: "warn" }, (_req, reply) => {
    try {
      store.ping();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  app.post("/api/rooms", (req, reply) => {
    const t = Date.now();
    const w = created.get(req.ip);
    if (w && t - w.since < MINUTE) {
      if (w.count >= roomsPerMinute) {
        const wait = Math.max(1, Math.ceil((w.since + MINUTE - t) / 1000));
        return reply
          .code(429)
          .header("retry-after", String(wait))
          .send({ error: "Too many rooms created; try again in a minute" });
      }
      w.count++;
    } else {
      created.set(req.ip, { count: 1, since: t });
    }
    return reply.code(201).send({ code: hub.createRoom() });
  });

  // Errors from browsers, so problems on a deployment show up in its log. Only what the schema allows is
  // logged: message, stack, route pattern, app version and user agent, capped, with paths scrubbed. The
  // route's own request log is off (logLevel), so no IP address or URL is written for it.
  const reported = new Map<string, { count: number; since: number }>();
  let reportsWindow = { count: 0, since: 0 };
  app.post("/api/client-errors", { logLevel: "warn", bodyLimit: 16 * 1024 }, (req, reply) => {
    const t = Date.now();
    if (t - reportsWindow.since >= MINUTE) reportsWindow = { count: 0, since: t };
    let w = reported.get(req.ip);
    if (!w || t - w.since >= MINUTE) {
      w = { count: 0, since: t };
      reported.set(req.ip, w);
    }
    w.count++;
    if (w.count > clientErrorsPerMinute || reportsWindow.count >= CLIENT_ERRORS_PER_MINUTE_TOTAL) {
      return reply.code(429).send({ error: "Too many error reports" });
    }
    const parsed = ClientErrorReportSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Not a client error report" });
    reportsWindow.count++;
    const r = parsed.data;
    const userAgent = (req.headers["user-agent"] ?? "").slice(0, CLIENT_ERROR_LIMITS.userAgent);
    app.log.warn(
      {
        clientError: {
          message: scrubPaths(r.message),
          ...(r.stack !== undefined && { stack: scrubPaths(r.stack) }),
          route: r.route,
          version: r.version,
          userAgent,
        },
      },
      "client error",
    );
    return reply.code(204).send();
  });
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

  // Stats are per room: names are not accounts, so one "Ann" must not see another room's "Ann".
  const roomPlayerStats = (code: string, name: string, reply: FastifyReply) => {
    const room = RoomCodeSchema.safeParse(code);
    if (!room.success || !store.roomExists(room.data)) return reply.code(404).send({ error: "Room not found" });
    return summarisePlayer(name.trim(), store.playerGames(room.data, name.trim()));
  };
  // By player id (the name in base64url), so names with "%" or "/" never need escapes in the path.
  app.get<{ Params: { code: string; id: string } }>("/api/rooms/:code/stats/:id", (req, reply) => {
    const name = playerName(req.params.id);
    if (name === null) return reply.code(404).send({ error: "Player not found" });
    return roomPlayerStats(req.params.code, name, reply);
  });
  app.get<{ Params: { code: string; name: string } }>("/api/rooms/:code/players/:name/stats", (req, reply) =>
    roomPlayerStats(req.params.code, req.params.name, reply),
  );

  app.register((scope, _opts, done) => {
    scope.get("/ws", { websocket: true }, (socket) => {
      alive.set(socket, true);
      socket.on("pong", () => alive.set(socket, true));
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
        alive.delete(socket);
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
