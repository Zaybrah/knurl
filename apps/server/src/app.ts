import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import {
  CLIENT_ERROR_LIMITS,
  ClientErrorReportSchema,
  playerName,
  RoomCodeSchema,
  routePattern,
  scrubPaths,
  toSnapshot,
} from "@knurl/protocol";
import { boardOf, gameState, isComputer } from "@knurl/rules";
import Fastify, { type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";
import type { WebSocket } from "ws";
import { addressKey, truncateAddress } from "./address";
import type { LogClientAddress } from "./config";
import { CLOSE, Hub, type HubOptions } from "./hub";
import { JoinLimit } from "./join-limit";
import { matchRoutes } from "./match-routes";
import { MinuteLimit } from "./minute-limit";
import { summarisePlayer } from "./stats";
import { GameFactsCache } from "./summaries";
import type { GameRecord, Store } from "./store";
import { trainingRoutes } from "./training/routes";
import { asksVisitors, hasTraining, inPlace, TrainingStore, type TrainingOptions } from "./training/training-store";

export interface AppOptions {
  store: Store;
  /**
   * Pictures for training the camera model, from phones let in with this code. Without a code nobody can send, see or
   * delete any; those of before still lose what links them to a room.
   */
  training?: Omit<TrainingOptions, "now" | "turnsOf" | "isComputers" | "isElsewhere"> | undefined;
  /** Passes on what a phone and a screen in one room need to show the camera on the TV. */
  cameraOnTv?: boolean;
  /** Matches between two homes. Off until the pages can do it: a room that has a match can't start a game itself. */
  twoHomes?: boolean;
  publicDir?: string | undefined;
  /** A folder outside it, for camera models that are only a trial. It can come and go while the server runs. */
  trialModels?: string | undefined;
  logger?: FastifyServerOptions["logger"];
  /** Trust X-Forwarded-* headers: true, false, or the number of reverse-proxy hops (default 1). */
  trustProxy?: boolean | number;
  /**
   * How long a socket may stay open without sending hello (default 30 s). As long as the client's longest
   * wait for a handshake, so a link whose answers are slow still joins on a later attempt.
   */
  helloTimeoutMs?: number;
  /** Sockets one IP address may have open without having sent hello yet. */
  pendingSocketsPerIp?: number;
  /** Sockets all addresses together may have open without having sent hello. */
  pendingSocketsTotal?: number;
  /** Ping interval; sockets that miss a pong are dropped at the next ping. */
  heartbeatMs?: number;
  /** Rooms a single IP address may create per minute. */
  roomsPerMinute?: number;
  /** Requests about rooms, past games and stats a single IP address may make per minute. */
  readsPerMinute?: number;
  /** Rooms that don't exist a single IP address may try to join per minute. */
  unknownRoomsPerMinute?: number;
  /** Client error reports a single IP address (or IPv6 /64) may send per minute. */
  clientErrorsPerMinute?: number;
  /** How the request log shows client addresses (default: truncated to /24 or /48). */
  logClientAddress?: LogClientAddress;
  /** The clock for the client error windows; for tests. */
  now?: () => number;
  /** Rooms unused for this long are deleted with their games; 0 keeps them forever. */
  roomTtlMs?: number;
  hub?: HubOptions;
}

const MINUTE = 60_000;
/**
 * Client error reports logged per minute from everyone together, in number and in bytes, so neither a
 * broken release nor someone with many addresses can fill the disk: at most about 70 MB of log a day.
 */
const CLIENT_ERRORS_PER_MINUTE_TOTAL = 20;
const CLIENT_ERROR_BYTES_PER_MINUTE = 48 * 1024;
/** The same message and stack is logged once per this window; the next line says how often it repeated. */
const CLIENT_ERROR_REPEAT_MS = 10 * MINUTE;
const CLIENT_ERROR_KINDS_REMEMBERED = 500;
/** Messages about the camera on the TV from one address: a home has a phone and a few screens, with 20 each. */
const VIDEO_SIGNALS_PER_MINUTE = 100;
/** A device that is there answers in far less. */
const IS_THERE_MS = 2000;
const HOUR = 60 * MINUTE;
/** ONNX Runtime's files for the camera model live under /ort/<its version>/, so they never change. */
const ORT_FILE = /[\\/]ort[\\/]\d[^\\/]*[\\/][^\\/]+$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
/**
 * For /speed-test only: with these a browser lets a page use more than one core of the processor. They also keep out what
 * comes from other sites and doesn't allow that, so no other page gets them.
 */
const MORE_CORES = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
/** A camera model file name, as model.json names it: no paths. */
const MODEL_FILE = /^\w[\w.-]*\.onnx$/;
/** The only files that come from `trialModels`. No release has such a number, so none of those can be replaced there. */
const TRIAL_MODEL = /^knurl-darts-0\.0\.\d{1,3}\.onnx$/;
/** A model with its version in the name (knurl-darts-0.1.0.onnx): a new model gets a new name. */
const VERSIONED_MODEL = /[\\/]models[\\/][\w.-]*-\d+\.\d+\.\d+\.onnx$/;

export async function buildApp(o: AppOptions) {
  const { store, publicDir, logger = false, helloTimeoutMs = 30_000, heartbeatMs = 30_000 } = o;
  const pendingSocketsPerIp = o.pendingSocketsPerIp ?? 20;
  const pendingSocketsTotal = o.pendingSocketsTotal ?? 500;
  const roomsPerMinute = o.roomsPerMinute ?? 10;
  const readsPerMinute = o.readsPerMinute ?? 120;
  const clientErrorsPerMinute = o.clientErrorsPerMinute ?? 10;
  const now = o.now ?? Date.now;
  const roomTtlMs = o.roomTtlMs ?? 30 * 24 * HOUR;
  const trust = o.trustProxy ?? 1;
  // A hop count trusts only the nearest proxies, so the client's own address is the one the last
  // trusted proxy appended to X-Forwarded-For, not a value the client wrote itself.
  const app = Fastify({
    logger: withPrivateRequests(logger, o.logClientAddress ?? "truncated"),
    trustProxy: typeof trust === "number" ? (_addr, hop) => hop < trust : trust,
  });
  const hub = new Hub(store, {
    video: o.cameraOnTv ?? false,
    asksPictures: () =>
      orElse(null, () =>
        training && o.training?.code !== undefined && asksVisitors(o.training)
          ? { room: training.hasRoomForVisitors(), ...(o.training.ai !== undefined && { ai: o.training.ai }) }
          : null,
      ),
    ...(o.twoHomes && { matches: store.matches }),
    // The same figures as on the page with this player's statistics.
    doublesOf: (room, name) => summarisePlayer(name, store.playerGames(room, name), (g) => facts.get(g)).doubles,
    ...o.hub,
    onTimerError: (err) => app.log.error({ err }, "something failed in a room that nobody was waiting for"),
    // Only for games that have pictures. The game itself never waits for it, or notices when it fails.
    onGame: (change) => {
      try {
        if (o.training?.code !== undefined) training?.scoreChanged(change);
      } catch (err) {
        app.log.error({ err }, "the score of training pictures couldn't be saved");
      }
    },
    testEvenings: {
      state: (room) => orElse(null, () => training?.testEvening(room) ?? null),
      turn: (room, on) =>
        orElse(false, () => {
          training?.turnTestEvening(room, on);
          return training !== undefined;
        }),
      gameStarted: (game) => orElse(undefined, () => training?.testGame(game)),
      isTest: (game) => orElse(false, () => training?.isTest(game) ?? false),
    },
  });
  /** Games go on whatever happens to the training pictures. */
  const orElse = <T>(otherwise: T, work: () => T): T => {
    try {
      return work();
    } catch (err) {
      app.log.error({ err }, "something about the training pictures couldn't be read or saved");
      return otherwise;
    }
  };
  const joins = new JoinLimit({ now, ...(o.unknownRoomsPerMinute && { unknownPerMinute: o.unknownRoomsPerMinute }) });
  const videoSignals = new MinuteLimit(VIDEO_SIGNALS_PER_MINUTE, now);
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
  // Requests about rooms, past games and stats per IP: each can replay many games, or be a guess at a room's code.
  const reads = new Map<string, { count: number; since: number }>();
  const turnsOf = (place: string, id: string) => {
    const { room, board } = inPlace(place);
    const game = store.getGame(id);
    if (game?.room !== room || (game.log.config.boards === undefined) !== (board === undefined)) return null;
    if (board === undefined) return game.log.turns;
    const { log, turns } = gameState(game.log);
    return log.turns.map((turn, i) => (boardOf(log.config, turns[i]!.player) === board ? turn : []));
  };
  const isElsewhere = (id: string, turn: number, board: number | undefined) => {
    const log = store.getGame(id)?.log;
    const player = log?.config.boards && gameState(log).turns[turn]?.player;
    return player !== undefined && boardOf(log!.config, player) !== board;
  };
  const isComputers = (id: string, turn: number) => {
    const log = store.getGame(id)?.log;
    const player = log && gameState(log).turns[turn]?.player;
    return player !== undefined && isComputer(log!.config, player);
  };
  const openTraining = (options: NonNullable<AppOptions["training"]>) => {
    const fromPublic = publicDir === undefined ? ".." : relative(publicDir, options.dir);
    if (!fromPublic.startsWith("..") && !isAbsolute(fromPublic))
      throw new Error("The training pictures can't be in the public folder");
    try {
      return new TrainingStore({ ...options, now, turnsOf, isComputers, isElsewhere });
    } catch (err) {
      // Games come first: they don't need it.
      app.log.error({ err }, "training pictures are off: their folder can't be used");
      return undefined;
    }
  };
  const training =
    o.training && (o.training.code !== undefined || hasTraining(o.training.dir)) ? openTraining(o.training) : undefined;
  const cleanup = () => {
    const t = Date.now();
    try {
      training?.cleanup();
    } catch (err) {
      app.log.error({ err }, "cleaning up the training pictures failed");
    }
    void training?.deleteOldOfVisitors().catch((err: unknown) => {
      app.log.error({ err }, "deleting the old pictures of visitors failed; it tries again in an hour");
    });
    for (const [ip, w] of created) if (t - w.since >= MINUTE) created.delete(ip);
    for (const [ip, w] of reads) if (t - w.since >= MINUTE) reads.delete(ip);
    joins.cleanup();
    videoSignals.cleanup();
    hub.asks.cleanup();
    for (const [ip, w] of reported) if (t - w.since >= MINUTE) reported.delete(ip);
    for (const [k, r] of repeats) if (t - r.since >= CLIENT_ERROR_REPEAT_MS) repeats.delete(k);
    // At the start and from a timer, so an error here would stop the server, or keep it from starting. They go an hour later.
    try {
      const removed = roomTtlMs > 0 ? store.deleteIdleRooms(t - roomTtlMs, hub.liveRooms()) : 0;
      if (removed > 0) app.log.info(`deleted ${removed} idle rooms`);
    } catch (err) {
      app.log.error({ err }, "cleaning up the idle rooms failed; it tries again in an hour");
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
    training?.close();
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

  /** False (and a 429 sent) when this address has made enough rooms for the minute. */
  const mayMakeRoom = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const t = Date.now();
    const key = addressKey(req.ip);
    const w = created.get(key);
    if (w && t - w.since < MINUTE) {
      if (w.count >= roomsPerMinute) {
        const wait = Math.max(1, Math.ceil((w.since + MINUTE - t) / 1000));
        void reply
          .code(429)
          .header("retry-after", String(wait))
          .send({ error: "Too many rooms created; try again in a minute" });
        return false;
      }
      w.count++;
    } else {
      created.set(key, { count: 1, since: t });
    }
    return true;
  };
  app.post("/api/rooms", (req, reply) =>
    mayMakeRoom(req, reply) ? reply.code(201).send({ code: hub.createRoom() }) : reply,
  );

  // Errors from browsers, so problems on a deployment show up in its log. Only what the schema allows is
  // logged: message, stack, route pattern, app version and user agent, capped, with paths scrubbed. The
  // route's own request log is off (logLevel), so no IP address or URL is written for it.
  const reported = new Map<string, { count: number; since: number }>();
  const repeats = new Map<string, { since: number; repeated: number }>();
  let reportsWindow = { count: 0, bytes: 0, since: 0 };
  app.post("/api/client-errors", { logLevel: "warn", bodyLimit: 16 * 1024 }, (req, reply) => {
    const t = now();
    if (t - reportsWindow.since >= MINUTE) reportsWindow = { count: 0, bytes: 0, since: t };
    const address = addressKey(req.ip);
    let w = reported.get(address);
    if (!w || t - w.since >= MINUTE) {
      w = { count: 0, since: t };
      reported.set(address, w);
    }
    w.count++;
    if (w.count > clientErrorsPerMinute || reportsWindow.count >= CLIENT_ERRORS_PER_MINUTE_TOTAL) {
      return reply.code(429).send({ error: "Too many error reports" });
    }
    const parsed = ClientErrorReportSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Not a client error report" });
    const r = parsed.data;
    const message = scrubPaths(r.message);
    const stack = r.stack === undefined ? undefined : scrubPaths(r.stack);
    // A broken screen sends the same error from every device: log it once per window, with a count.
    const kind = `${message}\n${stack ?? ""}`;
    const seen = repeats.get(kind);
    if (seen && t - seen.since < CLIENT_ERROR_REPEAT_MS) {
      seen.repeated++;
      return reply.code(204).send();
    }
    const clientError = {
      message,
      ...(stack !== undefined && { stack }),
      route: r.route,
      version: r.version,
      userAgent: (req.headers["user-agent"] ?? "").slice(0, CLIENT_ERROR_LIMITS.userAgent),
      ...(seen && seen.repeated > 0 && { repeated: seen.repeated }),
    };
    const bytes = JSON.stringify(clientError).length;
    if (reportsWindow.bytes + bytes > CLIENT_ERROR_BYTES_PER_MINUTE) {
      return reply.code(429).send({ error: "Too many error reports" });
    }
    reportsWindow.count++;
    reportsWindow.bytes += bytes;
    repeats.delete(kind);
    repeats.set(kind, { since: t, repeated: 0 });
    if (repeats.size > CLIENT_ERROR_KINDS_REMEMBERED) repeats.delete(repeats.keys().next().value!);
    app.log.warn({ clientError }, "client error");
    return reply.code(204).send();
  });
  /** False (and a 429 sent) when this address has used up its requests for the minute. */
  const readAllowed = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const t = Date.now();
    const key = addressKey(req.ip);
    const w = reads.get(key);
    if (!w || t - w.since >= MINUTE) {
      reads.set(key, { count: 1, since: t });
      return true;
    }
    if (w.count >= readsPerMinute) {
      void reply
        .code(429)
        .header("retry-after", String(Math.max(1, Math.ceil((w.since + MINUTE - t) / 1000))))
        .send({ error: "Too many requests; try again in a minute" });
      return false;
    }
    w.count++;
    return true;
  };
  app.get<{ Params: { code: string } }>("/api/rooms/:code", (req, reply) => {
    if (!readAllowed(req, reply)) return reply;
    const code = RoomCodeSchema.safeParse(req.params.code);
    const info = code.success ? hub.roomInfo(code.data) : undefined;
    if (!code.success || !info) return reply.code(404).send({ error: "Room not found" });
    return { code: code.data, members: info.members, game: info.game ? toSnapshot(info.game.id, info.game.log) : null };
  });

  const facts = new GameFactsCache();

  /** What a list of past games of a room shows about one: its settings, result and size, without the darts. */
  const gameItem = (g: GameRecord, room: string) => {
    const f = facts.get(g);
    return {
      id: g.id,
      kind: g.log.config.kind,
      // Games saved before matches existed have no legs field; they were single legs.
      config: { ...g.log.config, legs: f.legsToWin },
      players: g.log.config.players,
      status: g.status,
      winner: g.winner,
      ...(f.tie && { tie: f.tie }),
      legsWon: f.legsWon,
      darts: f.darts,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
      // It was played in the room of a match.
      ...(g.room !== room && { twoHomes: true }),
    };
  };

  app.get<{ Params: { code: string } }>("/api/rooms/:code/games", (req, reply) => {
    if (!readAllowed(req, reply)) return reply;
    const code = RoomCodeSchema.safeParse(req.params.code);
    if (!code.success || !store.roomExists(code.data)) return reply.code(404).send({ error: "Room not found" });
    return { games: store.roomGames(code.data).map((g) => gameItem(g, code.data)) };
  });

  // A room's game, with each player's stats over the whole match (heatmap included). Only through its
  // room, like player stats: a game id alone does not show another room's game here.
  app.get<{ Params: { code: string; id: string } }>("/api/rooms/:code/games/:id", (req, reply) => {
    if (!readAllowed(req, reply)) return reply;
    const code = RoomCodeSchema.safeParse(req.params.code);
    const g = code.success ? store.roomGame(code.data, req.params.id) : undefined;
    if (!code.success || !g) return reply.code(404).send({ error: "Game not found" });
    const { stats, highest } = facts.get(g);
    return { ...gameItem(g, code.data), stats, ...(highest && { highest }) };
  });

  // Stats are per room: names are not accounts, so one "Ann" must not see another room's "Ann".
  const roomPlayerStats = (code: string, name: string, reply: FastifyReply) => {
    const room = RoomCodeSchema.safeParse(code);
    if (!room.success || !store.roomExists(room.data)) return reply.code(404).send({ error: "Room not found" });
    return summarisePlayer(name.trim(), store.playerGames(room.data, name.trim()), (g) => facts.get(g));
  };
  // By player id (the name in base64url), so names with "%" or "/" never need escapes in the path.
  app.get<{ Params: { code: string; id: string } }>("/api/rooms/:code/stats/:id", (req, reply) => {
    if (!readAllowed(req, reply)) return reply;
    const name = playerName(req.params.id);
    if (name === null) return reply.code(404).send({ error: "Player not found" });
    return roomPlayerStats(req.params.code, name, reply);
  });
  app.get<{ Params: { code: string; name: string } }>("/api/rooms/:code/players/:name/stats", (req, reply) =>
    readAllowed(req, reply) ? roomPlayerStats(req.params.code, req.params.name, reply) : reply,
  );

  if (o.twoHomes)
    await app.register(matchRoutes, {
      ...{ prefix: "/api/matches", store, hub, mayMakeRoom, mayAsk: readAllowed },
      gate: (req: FastifyRequest) => joins.for(addressKey(req.ip)),
    });
  // Somebody can have the address of such a page. It says this then, and not that something went wrong.
  else
    for (const url of ["/api/matches", "/api/matches/*"])
      app.post(url, (_req, reply) => reply.code(404).send({ error: "This server has no matches", reason: "off" }));

  if (training && o.training?.code !== undefined)
    await app.register(
      trainingRoutes({
        ...{ store: training, now, hub },
        asks: asksVisitors(o.training),
        perDay: o.training.visitors?.perDay,
        ai: o.training.ai,
      }),
      { prefix: "/api/training" },
    );

  // Sockets per IP that haven't sent hello: the hello timeout is long (see helloTimeoutMs), so this caps
  // how many one address can hold open without joining. The total bounds them however many addresses
  // a client has (an IPv6 /48, a botnet).
  const pending = new Map<string, number>();
  let pendingTotal = 0;
  app.register((scope, _opts, done) => {
    scope.get("/ws", { websocket: true }, (socket, req) => {
      const ip = addressKey(clientAddress(req));
      if ((pending.get(ip) ?? 0) >= pendingSocketsPerIp) {
        socket.close(1008, "too many connections");
        return;
      }
      if (pendingTotal >= pendingSocketsTotal) {
        socket.close(CLOSE.later, "try again later");
        return;
      }
      pending.set(ip, (pending.get(ip) ?? 0) + 1);
      pendingTotal++;
      let counted = true;
      const settle = () => {
        if (!counted) return;
        counted = false;
        pendingTotal--;
        const n = (pending.get(ip) ?? 1) - 1;
        if (n > 0) pending.set(ip, n);
        else pending.delete(ip);
      };
      alive.set(socket, true);
      socket.on("pong", () => alive.set(socket, true));
      const session = hub.open(
        {
          send: (m) => {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
          },
          close: (code, reason) => socket.close(code, reason),
          waiting: () => socket.bufferedAmount,
          isThere: (answer) => {
            const done = (yes: boolean) => {
              clearTimeout(timer);
              socket.off("pong", isThere);
              socket.off("close", isGone);
              answer(yes);
            };
            const isThere = () => done(true);
            const isGone = () => done(false);
            const timer = setTimeout(isGone, IS_THERE_MS);
            socket.on("pong", isThere);
            socket.on("close", isGone);
            if (socket.readyState === socket.OPEN) socket.ping();
          },
        },
        joins.for(ip),
        () => videoSignals.allows(ip),
        ip,
      );
      const timer = setTimeout(() => {
        if (!session.joined) socket.close(CLOSE.helloTimeout, "hello expected");
      }, helloTimeoutMs);
      socket.on("message", (data: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        try {
          session.message(data.toString("utf8"));
          if (session.joined) settle();
        } catch (err) {
          app.log.error({ err }, "failed to handle message");
          socket.close(1011, "internal error");
        }
      });
      socket.on("close", () => {
        settle();
        clearTimeout(timer);
        alive.delete(socket);
        // Nobody waits for an answer here, so nothing else would catch it.
        try {
          session.close();
        } catch (err) {
          app.log.error({ err }, "failed to handle a connection that closed");
        }
      });
    });
    done();
  });

  if (publicDir) {
    await app.register(fastifyStatic, {
      root: publicDir,
      wildcard: false,
      // Brotli copies made at build time (the ONNX Runtime files), for browsers that accept them.
      preCompressed: true,
      setHeaders: (reply, path) => {
        if (ORT_FILE.test(path) || VERSIONED_MODEL.test(path)) void reply.header("Cache-Control", IMMUTABLE);
      },
    });
    // The files above are found when the server starts. The camera model can be added later (copied into
    // a running container), so it is looked up on each request; one present at start is served above.
    const models = join(publicDir, "models");
    app.get<{ Params: { file: string } }>("/models/:file", (req, reply) => {
      const { file } = req.params;
      if (MODEL_FILE.test(file) && existsSync(join(models, file))) return reply.sendFile(file, models);
      if (!TRIAL_MODEL.test(file)) return reply.callNotFound();
      const { trialModels } = o;
      if (trialModels && lstatSync(join(trialModels, file), { throwIfNoEntry: false })?.isFile())
        return reply.sendFile(file, trialModels);
      // It can be there a moment later.
      reply.header("cache-control", "no-store").callNotFound();
      return reply;
    });
  }
  // Always our own: Fastify's default 404 handler logs "Route GET:<path> not found" with the path as typed.
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split("?")[0]!;
    const page = !/^\/(api|ws|assets|ort|models)(\/|$)/.test(path);
    // Pages get the app shell: client-side routes such as /r/K7QP2M/remote with 200, anything else with
    // 404 (the app then shows "Page not found"). A missing file, such as a removed /assets chunk an old
    // page asks for, is a plain 404, so it fails instead of loading HTML as a script.
    if (publicDir && req.method === "GET" && page) {
      const page = routePattern(path);
      if (page === "/speed-test") void reply.headers(MORE_CORES);
      return reply
        .code(page === "other" || (/^\/(training|send-darts)/.test(page) && !training) ? 404 : 200)
        .sendFile("index.html");
    }
    return reply.code(404).send({ error: "Not found" });
  });

  return app;
}

/**
 * The client's address. Reading it throws for a socket without one (an injected test socket), and it is
 * undefined for a peer that went away during the upgrade.
 */
function clientAddress(req: FastifyRequest): string {
  try {
    return req.ip ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** The paths Knurl serves, after scrubPaths. Anything else is logged as "(other path)". */
const KNOWN_PATHS = [
  /^\/(join|privacy|send-darts|camera-test|speed-test|computer-test|training(\/phone)?)?$/,
  /^\/r\/:code(\/(scoreboard|remote|camera|stats\/:id|games(\/:id)?|two-homes\/(scoreboard|remote|camera)))?$/,
  /^\/m\/:code$/,
  /^\/api\/rooms(\/:code(\/(games(\/:id)?|stats\/:id|players\/:name\/stats))?)?$/,
  /^\/api\/matches(\/(look|join|at|out|home|back|stop))?$/,
  /^\/api\/client-errors$/,
  /^\/api\/training(\/(phone(\/(pictures|left|again))?|phones(\/(link|visitor))?|link|pictures|logs))?$/,
  /^\/(ws|healthz)$/,
  /^\/(assets\/)?[\w.-]+\.(html|js|css|svg|png|webmanifest|ico|woff2?|map)$/,
  /^\/ort\/[\d.]+\/[\w.-]+\.(mjs|wasm)$/,
  /^\/models\/[\w.-]+\.onnx$/,
];

/**
 * A path for the log. Codes, ids and names in the paths Knurl serves are replaced; a path of any other
 * shape was typed by hand and may hold anything, so it is not logged at all.
 */
function logPath(url: string): string {
  const path = scrubPaths(url);
  return KNOWN_PATHS.some((p) => p.test(path)) ? path : "(other path)";
}

/**
 * The request log without personal data: client addresses truncated (or left out), no remote port, and
 * room codes, player ids and names in paths replaced. Rate limits still see full addresses, in memory.
 */
function withPrivateRequests(logger: AppOptions["logger"], addresses: LogClientAddress): AppOptions["logger"] {
  if (!logger) return logger;
  const base = logger === true ? {} : logger;
  const req = (r: FastifyRequest) => ({
    method: r.method,
    url: logPath(r.url),
    ...(addresses !== "none" && { remoteAddress: addresses === "full" ? r.ip : truncateAddress(r.ip) }),
  });
  return { ...base, serializers: { ...(base as { serializers?: object }).serializers, req } };
}
