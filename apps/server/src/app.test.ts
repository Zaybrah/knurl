import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { PROTOCOL_VERSION, playerId, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { buildApp } from "./app";
import { CLOSE } from "./hub";
import { Store } from "./store";

type App = Awaited<ReturnType<typeof buildApp>>;
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function start(store = new Store(":memory:"), opts: Partial<Parameters<typeof buildApp>[0]> = {}) {
  const app = await buildApp({ store, ...opts });
  await app.ready();
  cleanup.push(async () => {
    await app.close();
    try {
      store.close();
    } catch {
      // already closed by a restart test
    }
  });
  return app;
}

async function createRoom(app: App): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/rooms" });
  expect(res.statusCode).toBe(201);
  return res.json<{ code: string }>().code;
}

/** A WebSocket test client that queues incoming messages. */
async function client(app: App) {
  const ws = await app.injectWS("/ws");
  const inbox: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  let closed: { code: number } | null = null;
  ws.on("message", (data: Buffer) => {
    inbox.push(JSON.parse(data.toString()) as ServerMessage);
    waiters.splice(0).forEach((w) => w());
  });
  ws.on("close", (code: number) => {
    closed = { code };
    waiters.splice(0).forEach((w) => w());
  });
  cleanup.push(() => ws.terminate());
  const next = async <T extends ServerMessage["type"]>(type: T): Promise<Extract<ServerMessage, { type: T }>> => {
    for (;;) {
      const i = inbox.findIndex((m) => m.type === type);
      if (i >= 0) return inbox.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      if (closed) throw new Error(`closed (${closed.code}) while waiting for ${type}`);
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  /** Waits for a message of this type that matches, dropping earlier ones of the same type. */
  const until = async <T extends ServerMessage["type"]>(
    type: T,
    match: (m: Extract<ServerMessage, { type: T }>) => boolean,
  ): Promise<Extract<ServerMessage, { type: T }>> => {
    for (;;) {
      const m = await next(type);
      if (match(m)) return m;
    }
  };
  return {
    until,
    send: (m: ClientMessageInput | string) => ws.send(typeof m === "string" ? m : JSON.stringify(m)),
    next,
    /** The latest state, discarding older ones. */
    async latest() {
      let s = await next("state");
      for (let m = inbox.findIndex((x) => x.type === "state"); m >= 0; m = inbox.findIndex((x) => x.type === "state")) {
        s = inbox.splice(m, 1)[0] as typeof s;
      }
      return s;
    },
    closed: () =>
      new Promise<number>((r) => {
        if (closed) return r(closed.code);
        ws.on("close", (code: number) => r(code));
      }),
  };
}

async function joinRoom(app: App, room: string, role: "scoreboard" | "remote" | "camera", name?: string) {
  const c = await client(app);
  c.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, ...(name && { name }) });
  const welcome = await c.next("welcome");
  await c.next("state");
  return { ...c, welcome };
}

const throwDart = (segment: string) => ({ type: "throw" as const, dart: { segment } });

describe("server", () => {
  it("reports health", async () => {
    const app = await start();
    const res = await app.inject({ url: "/healthz" });
    expect(res.json()).toEqual({ ok: true });
  });

  it("plays a full 501 leg between a remote and a scoreboard, then serves stats", async () => {
    const app = await start();
    const room = await createRoom(app);
    const board = await joinRoom(app, room, "scoreboard");
    const remote = await joinRoom(app, room, "remote", "Phone");
    expect(remote.welcome.role).toBe("remote");
    const members = await board.until("members", (m) => m.members.length === 2);
    expect(members.members.map((m) => m.role).sort()).toEqual(["remote", "scoreboard"]);

    remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501 } });
    const started = await board.latest();
    expect(started.game?.summary.scores).toEqual([501, 501]);
    expect(started.cause?.by.role).toBe("remote");

    const script = "T20 T20 T20 | S1 S1 S1 | T20 T20 T20 | S5 S5 S5 | T20 T19 D12";
    for (const tok of script.split(" ")) remote.send(tok === "|" ? { type: "takeout" } : throwDart(tok));
    let s = await board.latest();
    while (!s.game?.summary.finished) s = await board.latest();
    expect(s.game.summary.winner).toBe(0);
    expect(s.game.summary.scores).toEqual([0, 483]);

    const ann = (await app.inject({ url: `/api/rooms/${room}/players/ann/stats` })).json<{
      wins: number;
      x01: { threeDartAverage: number; checkoutRate: number };
    }>();
    expect(ann.wins).toBe(1);
    expect(ann.x01.threeDartAverage).toBe(167);
    expect(ann.x01.checkoutRate).toBe(1);

    const list = (await app.inject({ url: `/api/rooms/${room.toLowerCase()}/games` })).json<{
      games: {
        id: string;
        status: string;
        config: { startScore: number; legs: number };
        legsWon: number[];
        darts: number;
      }[];
    }>();
    expect(list.games.map((g) => g.status)).toEqual(["finished"]);
    expect(list.games[0]).toMatchObject({ config: { startScore: 501, legs: 1 }, legsWon: [1, 0], darts: 15 });

    // The game through its room, with the stats of the whole match; not through another room.
    const one = await app.inject({ url: `/api/rooms/${room}/games/${s.game.id}` });
    expect(one.statusCode).toBe(200);
    expect(one.json<{ id: string; winner: number; stats: { name: string; darts: number }[] }>()).toMatchObject({
      id: s.game.id,
      status: "finished",
      winner: 0,
      stats: [
        { name: "Ann", darts: 9, threeDartAverage: 167 },
        { name: "Bob", darts: 6 },
      ],
    });
    const other = await createRoom(app);
    expect((await app.inject({ url: `/api/rooms/${other}/games/${s.game.id}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/rooms/${room}/games/g_nope` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/rooms/ZZZZ99/games/${s.game.id}` })).statusCode).toBe(404);
    // The id alone shows nothing.
    const alone = await app.inject({ url: `/api/games/${s.game.id}` });
    expect(alone.statusCode).toBe(404);
    expect(alone.body).not.toMatch(/Ann|Bob/);
  });

  it("corrects and undoes darts", async () => {
    const app = await start();
    const room = await createRoom(app);
    const remote = await joinRoom(app, room, "remote");
    remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    remote.send(throwDart("S20"));
    remote.send(throwDart("S1"));
    remote.send({ type: "correct", turn: 0, index: 1, dart: { segment: "T20" } });
    let s = await remote.latest();
    while (s.cause?.command.type !== "correct") s = await remote.latest();
    expect(s.game?.summary.scores).toEqual([421]);
    remote.send({ type: "undo" });
    s = await remote.latest();
    expect(s.game?.turns).toEqual([[{ segment: "S20" }]]);
  });

  it("returns game errors to the sender only", async () => {
    const app = await start();
    const room = await createRoom(app);
    const remote = await joinRoom(app, room, "remote");
    const board = await joinRoom(app, room, "scoreboard");
    remote.send({ ...throwDart("S20"), id: "a" });
    expect(await remote.next("error")).toMatchObject({ code: "no-game", id: "a" });
    remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    for (const seg of ["S1", "S1", "S1", "S1"]) remote.send(throwDart(seg));
    expect(await remote.next("error")).toMatchObject({ code: "turn-closed" });
    remote.send({ type: "game.start", config: { kind: "x01", players: [], startScore: 501 } });
    expect(await remote.next("error")).toMatchObject({ code: "bad-message" });
    remote.send({ type: "throw", id: "t21", dart: { segment: "T21" } });
    expect(await remote.next("error")).toMatchObject({ code: "bad-message", id: "t21" });
    remote.send("not json");
    expect(await remote.next("error")).toMatchObject({ code: "bad-message" });
    // The scoreboard saw the game start but none of the remote's errors.
    await board.until("state", (m) => m.game !== null);
    board.send({ type: "correct", turn: 999, index: 0, dart: { segment: "S1" }, id: "probe" });
    expect(await board.next("error")).toMatchObject({ code: "no-such-dart", id: "probe" });
  });

  it("lets the camera throw and take out, but nothing else", async () => {
    const app = await start();
    const room = await createRoom(app);
    const remote = await joinRoom(app, room, "remote");
    const camera = await joinRoom(app, room, "camera");
    remote.send({ type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } });
    await camera.until("state", (m) => m.game !== null);
    camera.send({ type: "throw", dart: { segment: "T20", x: 0, y: -103, confidence: 0.9 }, source: "knurl-onnx" });
    const s = await remote.until("state", (m) => m.cause?.command.type === "throw");
    expect(s.game?.turns[0]).toEqual([{ segment: "T20", x: 0, y: -103 }]);
    expect(s.cause?.command).toMatchObject({ type: "throw", source: "knurl-onnx" });
    camera.send({ type: "undo" });
    expect(await camera.next("error")).toMatchObject({ code: "forbidden" });
  });

  it("requires hello first, and closes sockets for unknown rooms or silence", async () => {
    const app = await start(undefined, { helloTimeoutMs: 50 });
    const a = await client(app);
    a.send(throwDart("S1"));
    expect(await a.next("error")).toMatchObject({ code: "not-joined" });
    expect(await a.closed()).toBe(CLOSE.helloTimeout);
    const b = await client(app);
    b.send({ type: "hello", protocol: PROTOCOL_VERSION, room: "NOPE99", role: "remote" });
    expect(await b.next("error")).toMatchObject({ code: "no-room" });
    expect(await b.closed()).toBe(CLOSE.noRoom);
  });

  it("asks pages from before an update to reload: protocol 0 stays connected, others get 4426", async () => {
    const app = await start(undefined, { hub: { legacyNoticeMs: 50 } });
    const room = await createRoom(app);
    const old = await client(app);
    // What a page built for protocol 0 sends: it gets its lobby and a repeating reload notice, over an open socket.
    old.send({ type: "hello", protocol: 0, room, role: "scoreboard" } as never);
    expect(await old.next("welcome")).toMatchObject({ protocol: 0, room });
    expect(await old.next("state")).toMatchObject({ game: null });
    expect(await old.next("error")).toMatchObject({ message: "Knurl was updated. Reload this page." });
    expect(await old.next("error")).toMatchObject({ message: "Knurl was updated. Reload this page." });
    const future = await client(app);
    future.send({ type: "hello", protocol: PROTOCOL_VERSION + 1, room, role: "scoreboard" } as never);
    expect(await future.next("error")).toMatchObject({
      code: "bad-message",
      message: "Knurl was updated. Reload this page.",
    });
    expect(await future.closed()).toBe(CLOSE.outdated);
  });

  it("tells others when a member leaves", async () => {
    const app = await start();
    const room = await createRoom(app);
    const board = await joinRoom(app, room, "scoreboard");
    const remote = await joinRoom(app, room, "remote");
    await board.next("members");
    remote.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote" });
    expect(await remote.next("error")).toMatchObject({ code: "bad-message" });
    const ws = await client(app);
    ws.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "camera" });
    await board.until("members", (m) => m.members.length === 3);
    await cleanup.pop()!();
    const after = await board.until("members", (m) => m.members.length === 2);
    expect(after.members.map((m) => m.role).sort()).toEqual(["remote", "scoreboard"]);
  });

  it("restores the room's game after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "knurl.db");
    const store1 = new Store(path);
    const app1 = await start(store1);
    const room = await createRoom(app1);
    const remote = await joinRoom(app1, room, "remote");
    remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 301 } });
    remote.send(throwDart("T20"));
    let s = await remote.latest();
    while (s.cause?.command.type !== "throw") s = await remote.latest();
    await app1.close();
    store1.close();

    const app2 = await start(new Store(path));
    const info = (await app2.inject({ url: `/api/rooms/${room}` })).json<{
      game: { summary: { scores: number[] } };
    }>();
    expect(info.game.summary.scores).toEqual([241]);
    const c = await client(app2);
    c.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "scoreboard" });
    expect((await c.next("state")).game?.summary.scores).toEqual([241]);
  });

  it("gives the app shell 200 only for its own pages, 404 for other paths, and a plain 404 for missing files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-web-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Knurl</title>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
    const app = await start(undefined, { publicDir: dir });
    const get = async (url: string) => {
      const res = await app.inject({ url });
      return [
        res.statusCode,
        String(res.headers["content-type"]).split(";")[0],
        res.body.includes("<title>Knurl</title>"),
      ];
    };
    for (const page of [
      "/",
      "/join",
      "/privacy",
      "/camera-test",
      "/speed-test",
      "/computer-test",
      "/r/ABCDEF",
      "/r/abcdef/remote?x=1",
      "/r/ABCDEF/stats/QW5u",
      "/r/ABCDEF/games",
      "/r/ABCDEF/games/g_0123456789ab",
      "/r/ABCDEF/two-homes/remote",
      "/m/ABCDEF",
    ]) {
      expect(await get(page)).toEqual([200, "text/html", true]);
      // Only that one page is apart from other sites.
      const { headers } = await app.inject({ url: page });
      const isApart = page === "/speed-test";
      expect(headers["cross-origin-opener-policy"], page).toBe(isApart ? "same-origin" : undefined);
      expect(headers["cross-origin-embedder-policy"], page).toBe(isApart ? "require-corp" : undefined);
    }
    // Other paths still show the app's "Page not found", but say 404.
    for (const other of ["/nope", "/r/ABCDEF/nope", "/wp-login.php"]) {
      expect(await get(other)).toEqual([404, "text/html", true]);
    }
    // A removed chunk an old page asks for must fail as a script would expect, not load HTML.
    expect(await get("/assets/missing-abc123.js")).toEqual([404, "application/json", false]);
    expect(await get("/assets/index-abc123.js")).toEqual([200, "application/javascript", false]);
    for (const url of ["/assets/index-abc123.js", "/nope", "/api/nothing"])
      expect(Object.keys((await app.inject({ url })).headers).join(" "), url).not.toContain("cross-origin");
    expect(await get("/api/nothing")).toEqual([404, "application/json", false]);
  });

  it("serves ONNX Runtime's files as immutable, compressed for browsers that accept Brotli", async () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-web-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Knurl</title>");
    mkdirSync(join(dir, "ort", "1.31.1"), { recursive: true });
    const wasm = Buffer.from("\0asm".repeat(1000));
    writeFileSync(join(dir, "ort", "1.31.1", "ort.wasm"), wasm);
    writeFileSync(join(dir, "ort", "1.31.1", "ort.wasm.br"), brotliCompressSync(wasm));
    const app = await start(undefined, { publicDir: dir });
    const br = await app.inject({ url: "/ort/1.31.1/ort.wasm", headers: { "accept-encoding": "gzip, br" } });
    expect(br.statusCode).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers["content-type"]).toBe("application/wasm");
    expect(br.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(brotliDecompressSync(br.rawPayload)).toEqual(wasm);
    const plain = await app.inject({ url: "/ort/1.31.1/ort.wasm" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(plain.rawPayload).toEqual(wasm);
    // Only the versioned runtime is cached for good; a missing file is a plain 404, never the app shell.
    expect((await app.inject({ url: "/" })).headers["cache-control"]).not.toContain("immutable");
    const missing = await app.inject({ url: "/ort/1.31.1/nope.wasm" });
    expect([missing.statusCode, String(missing.headers["content-type"]).split(";")[0]]).toEqual([
      404,
      "application/json",
    ]);
  });

  it("serves a camera model file added after the server started, and only model files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-web-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Knurl</title>");
    writeFileSync(join(dir, "secret.onnx"), "not in models/");
    mkdirSync(join(dir, "models"));
    writeFileSync(join(dir, "models", "at-start-0.1.0.onnx"), "present at start");
    const app = await start(undefined, { publicDir: dir });
    const head = async (url: string) => {
      const res = await app.inject({ method: "HEAD", url });
      return [res.statusCode, String(res.headers["content-type"]).split(";")[0]];
    };
    expect(await head("/models/at-start-0.1.0.onnx")).toEqual([200, "application/octet-stream"]);
    expect(await head("/models/knurl-darts-0.1.0.onnx")).toEqual([404, "application/json"]);
    writeFileSync(join(dir, "models", "knurl-darts-0.1.0.onnx"), "model bytes");
    expect(await head("/models/knurl-darts-0.1.0.onnx")).toEqual([200, "application/octet-stream"]);
    expect((await app.inject({ url: "/models/knurl-darts-0.1.0.onnx" })).body).toBe("model bytes");
    // The version is in the name, so phones keep the 12.5 MB file across deploys; a name without one can change.
    writeFileSync(join(dir, "models", "custom.onnx"), "no version");
    const cache = async (url: string) => (await app.inject({ url })).headers["cache-control"];
    const immutable = "public, max-age=31536000, immutable";
    expect(await cache("/models/at-start-0.1.0.onnx")).toBe(immutable);
    expect(await cache("/models/knurl-darts-0.1.0.onnx")).toBe(immutable);
    expect(await cache("/models/custom.onnx")).not.toContain("immutable");
    // A GET for a missing model is a plain 404 too, not the app shell, and not cached.
    const missing = await app.inject({ url: "/models/other-1.0.0.onnx" });
    expect(missing.headers["content-type"]).toContain("application/json");
    expect(missing.headers["cache-control"]).toBeUndefined();
    for (const bad of ["/models/..%2Fsecret.onnx", "/models/%2e%2e%2fsecret.onnx", "/models/index.html"]) {
      expect((await app.inject({ url: bad })).statusCode).toBe(404);
    }
  });
  it("serves the web app with a fallback for client-side routes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-web-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Knurl</title>");
    writeFileSync(join(dir, "app.js"), "console.log(1)");
    const app = await start(undefined, { publicDir: dir });
    expect((await app.inject({ url: "/" })).body).toContain("<title>Knurl</title>");
    expect((await app.inject({ url: "/r/ABCD/remote" })).body).toContain("<title>Knurl</title>");
    expect((await app.inject({ url: "/app.js" })).body).toBe("console.log(1)");
    expect((await app.inject({ url: "/api/nope" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/rooms/ZZZZ" })).statusCode).toBe(404);
  });

  it("limits requests about rooms, past games and stats per IP address", async () => {
    const app = await start(undefined, { readsPerMinute: 3 });
    const room = await createRoom(app);
    const urls = [
      `/api/rooms/${room}/games`,
      `/api/rooms/${room}/games/g_nope`,
      `/api/rooms/${room}/stats/QW5u`,
      `/api/rooms/${room}/players/Ann/stats`,
      `/api/rooms/${room}/games/g_nope`,
    ];
    const codes = [];
    for (const url of urls) codes.push((await app.inject({ url })).statusCode);
    expect(codes).toEqual([200, 404, 200, 429, 429]);
    const limited = await app.inject({ url: `/api/rooms/${room}/games` });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    // Another address has its own allowance.
    expect(
      (await app.inject({ url: `/api/rooms/${room}/games`, headers: { "x-forwarded-for": "203.0.113.9" } })).statusCode,
    ).toBe(200);
  });

  it("limits guesses at a room's code per IP address, and still lets others in", async () => {
    const app = await start(undefined, { readsPerMinute: 3 });
    const room = await createRoom(app);
    const look = async (code: string, address?: string) =>
      (await app.inject({ url: `/api/rooms/${code}`, ...(address && { headers: { "x-forwarded-for": address } }) }))
        .statusCode;
    expect([
      await look("AAAA22"),
      await look("AAAA23"),
      await look(room),
      await look(room),
      await look("AAAA24"),
    ]).toEqual([404, 404, 200, 429, 429]);
    expect(await look(room, "203.0.113.9")).toBe(200);
    // Who is in the room already plays on.
    const phone = await joinRoom(app, room, "remote");
    expect(phone.welcome.room).toBe(room);
  });

  it("lets a TV and nine phones behind one address join by code and look at the stats within a minute", async () => {
    const app = await start();
    const room = await createRoom(app);
    const answers = new Set<number>();
    const get = async (path = "") => answers.add((await app.inject({ url: `/api/rooms/${room}${path}` })).statusCode);
    for (let device = 0; device < 10; device++) {
      // A mistyped code first, then the right one.
      await app.inject({ url: "/api/rooms/AAAA22" });
      await get();
      // The names of recent players, for a new game.
      await get("/games");
      // Everyone looks up the last games and four players' stats at the same time.
      await get("/games");
      for (const id of ["QW5u", "Qm9i", "Q2FyYQ", "RGFu"]) await get(`/stats/${id}`);
    }
    expect([...answers]).toEqual([200]);
  });

  it("caps the sockets one address has open before hello, and frees a place when one joins or closes", async () => {
    const app = await start(undefined, { pendingSocketsPerIp: 2 });
    const room = await createRoom(app);
    const a = await client(app);
    const b = await client(app);
    const c = await client(app);
    expect(await c.closed()).toBe(1008);
    // a joins: its place is free again.
    a.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote" });
    await a.next("welcome");
    const d = await client(app);
    d.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "scoreboard" });
    expect((await d.next("welcome")).role).toBe("scoreboard");
    // b is still waiting; with d joined, one more may wait.
    const e = await client(app);
    e.send({ type: "ping" });
    expect((await e.next("pong")).type).toBe("pong");
    const f = await client(app);
    expect(await f.closed()).toBe(1008);
    void b;
  });

  describe("guessing a room's code over the WebSocket", () => {
    /** Tries to join over a real connection, from this address. Returns every answer up to the end. */
    async function setupJoins(options: { unknownRoomsPerMinute?: number } = {}) {
      const clock = { now: Date.now() };
      const app = await start(undefined, { ...options, now: () => clock.now });
      await app.listen({ port: 0, host: "127.0.0.1" });
      const { port } = app.server.address() as AddressInfo;
      const join = (room: string, address: string, role = "remote") =>
        new Promise<{ answer: string; leave: () => Promise<void> }>((resolve, reject) => {
          const headers = { "x-forwarded-for": address };
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
          cleanup.push(() => ws.terminate());
          const types: string[] = [];
          const left = new Promise<void>((done) => ws.on("close", () => done()));
          const leave = () => (ws.close(), left);
          ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role })));
          ws.on("message", (data: Buffer) => {
            types.push((JSON.parse(data.toString()) as ServerMessage).type);
            if (types.includes("state")) resolve({ answer: "joined", leave });
          });
          ws.on("close", (code) => resolve({ answer: [...types, code].join(" "), leave }));
          ws.on("error", reject);
        });
      return { app, clock, join, room: await createRoom(app) };
    }

    it("gives right and wrong codes the same answer once the limit is reached, until the minute is over", async () => {
      const { clock, join, room } = await setupJoins();
      const guesser = "203.0.113.9";
      const answers = new Set<string>();
      for (let i = 0; i < 120; i += 20) {
        const tries = Array.from({ length: 20 }, (_, k) => join(`AAAA${100 + i + k}`, guesser));
        for (const t of await Promise.all(tries)) answers.add(t.answer);
      }
      expect([...answers]).toEqual(["error 4404"]);
      for (const code of ["AAAA22", room, "AAAA23", room]) expect((await join(code, guesser)).answer).toBe("1013");
      expect((await join(room, "203.0.113.10")).answer).toBe("joined");
      // What was refused doesn't count, so it isn't refused for ever.
      clock.now += 60_000;
      expect((await join(room, guesser)).answer).toBe("joined");
    });

    it("never refuses a phone that keeps losing its connection, also next to someone who guesses", async () => {
      const { join, room } = await setupJoins({ unknownRoomsPerMinute: 3 });
      const home = "203.0.113.9";
      for (let i = 0; i < 150; i++) {
        const phone = await join(room, home, "camera");
        expect(phone.answer, `time ${i}`).toBe("joined");
        await phone.leave();
        // Someone in the same house tries codes.
        if (i >= 50 && i < 60) await join(`AAAA${i}`, home);
      }
      expect((await join("AAAA22", home)).answer).toBe("1013");
    });

    it("counts the day from when a phone left, not from when it came in", async () => {
      const { clock, join, room } = await setupJoins({ unknownRoomsPerMinute: 1 });
      const home = "203.0.113.9";
      const tv = await join(room, home, "scoreboard");
      clock.now += 30 * 3_600_000;
      await tv.leave();
      // The server hears of it a moment later.
      await new Promise((r) => setTimeout(r, 100));
      clock.now += 23 * 3_600_000;
      await join("AAAA22", home);
      expect((await join("AAAA23", home)).answer).toBe("1013");
      expect((await join(room, home)).answer).toBe("joined");
    });

    it("doesn't count rooms that exist", async () => {
      const { app, join } = await setupJoins({ unknownRoomsPerMinute: 2 });
      for (let i = 0; i < 6; i++) expect((await join(await createRoom(app), "203.0.113.9")).answer).toBe("joined");
    });

    it("lets a home with a TV and nine phones in, each with some mistakes in the code", async () => {
      const { join, room } = await setupJoins();
      const home = "2001:db8:1:2::";
      const answers = await Promise.all(
        Array.from({ length: 10 }, async (_, i) => {
          for (const typo of ["2", "3", "4"]) await join(`AAAA${i}${typo}`, `${home}${i + 1}`);
          return (await join(room, `${home}${i + 1}`, i ? "remote" : "scoreboard")).answer;
        }),
      );
      expect(answers).toEqual(Array<string>(10).fill("joined"));
    });

    it("counts by the same address as the other limits: an IPv6 /64 is one, and a made-up header changes nothing", async () => {
      const { join, room } = await setupJoins({ unknownRoomsPerMinute: 2 });
      await join("AAAA22", "2001:db8:1:2::1");
      await join("AAAA23", "2001:db8:1:2::2");
      expect((await join(room, "2001:db8:1:2::3")).answer).toBe("1013");
      expect((await join(room, "2001:db8:1:3::1")).answer).toBe("joined");
      // One proxy is trusted, so only the last address counts.
      await join("AAAA22", "8.8.8.8, 203.0.113.9");
      await join("AAAA23", "8.8.4.4, 203.0.113.9");
      expect((await join(room, "1.1.1.1, 203.0.113.9")).answer).toBe("1013");
    });
  });

  it("caps the sockets waiting for hello across all addresses, closing more with 1013", async () => {
    const app = await start(undefined, { pendingSocketsTotal: 2 });
    const room = await createRoom(app);
    const a = await client(app);
    await client(app);
    const c = await client(app);
    expect(await c.closed()).toBe(1013);
    a.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote" });
    await a.next("welcome");
    const d = await client(app);
    d.send({ type: "ping" });
    expect((await d.next("pong")).type).toBe("pong");
    expect(await (await client(app)).closed()).toBe(1013);
  });

  it("waits 30 seconds for hello by default", async () => {
    const app = await start();
    const a = await client(app);
    let code: number | null = null;
    void a.closed().then((c) => (code = c));
    await new Promise((r) => setTimeout(r, 200));
    expect(code).toBeNull();
  });
  it("limits room creation per IP address", async () => {
    const app = await start(undefined, { roomsPerMinute: 2 });
    expect((await app.inject({ method: "POST", url: "/api/rooms" })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/api/rooms" })).statusCode).toBe(201);
    const limited = await app.inject({ method: "POST", url: "/api/rooms" });
    expect(limited.statusCode).toBe(429);
    // Seconds until the address's one-minute window ends.
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(Number(limited.headers["retry-after"])).toBeLessThanOrEqual(60);
    const other = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(other.statusCode).toBe(201);
  });

  it("uses the address the proxy appended, so a client cannot spoof X-Forwarded-For (one hop)", async () => {
    const app = await start(undefined, { roomsPerMinute: 1 });
    const post = (xff: string) =>
      app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": xff } });
    expect((await post("203.0.113.1, 198.51.100.7")).statusCode).toBe(201);
    expect((await post("203.0.113.2, 198.51.100.7")).statusCode).toBe(429);
  });

  it("scopes player stats to a room", async () => {
    const app = await start();
    const a = await createRoom(app);
    const b = await createRoom(app);
    for (const room of [a, b]) {
      const remote = await joinRoom(app, room, "remote");
      remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
      remote.send(throwDart(room === a ? "T20" : "S1"));
      await remote.until("state", (m) => m.cause?.command.type === "throw");
    }
    const stats = (await app.inject({ url: `/api/rooms/${a}/players/ANN/stats` })).json<{ x01: { points: number } }>();
    expect(stats.x01.points).toBe(60);
    const byId = (await app.inject({ url: `/api/rooms/${a}/stats/${playerId("Ann")}` })).json<{
      x01: { points: number };
    }>();
    expect(byId.x01.points).toBe(60);
    expect((await app.inject({ url: `/api/rooms/${a}/stats/abc%25` })).statusCode).toBe(404);
    // Ids that decode past U+10FFFF or to a surrogate are not players, not server errors.
    for (const id of ["97-_vw", "9JCAgA", "7aCA"]) {
      const res = await app.inject({ url: `/api/rooms/${a}/stats/${id}` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Player not found" });
    }
    expect((await app.inject({ url: "/api/players/ann/stats" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/rooms/NOPE99/players/ann/stats" })).statusCode).toBe(404);
  });

  it("drops sockets that stop answering pings, and keeps the ones that answer", async () => {
    // Only the server's interval, so it asks when this test says so, and an answer may take as long as it does.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    cleanup.push(() => void vi.useRealTimers());
    const app = await start(undefined, { heartbeatMs: 1000 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const room = await createRoom(app);
    const open = (autoPong: boolean) =>
      new Promise<WebSocket>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { autoPong });
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "scoreboard" }));
          resolve(ws);
        });
      });
    const healthy = await open(true);
    const ghost = await open(false);
    cleanup.push(() => [healthy, ghost].forEach((ws) => ws.terminate()));
    const beat = () => vi.advanceTimersByTime(1000);
    const isAsked = (ws: WebSocket) => new Promise((r) => ws.once("ping", r));
    /** The server has heard all that this one sent before, so also its answer to a ping. */
    const isHeard = (ws: WebSocket) =>
      new Promise<void>((resolve) => {
        const hear = (data: Buffer) => {
          if ((JSON.parse(data.toString()) as ServerMessage).type !== "pong") return;
          ws.off("message", hear);
          resolve();
        };
        ws.on("message", hear);
        ws.send(JSON.stringify({ type: "ping" }));
      });
    const members = async () =>
      (await app.inject({ url: `/api/rooms/${room}` })).json<{ members: unknown[] }>().members.length;
    await Promise.all([isHeard(healthy), isHeard(ghost)]);
    const asked = Promise.all([isAsked(healthy), isAsked(ghost)]);
    beat();
    await asked;
    await Promise.all([isHeard(healthy), isHeard(ghost)]);
    expect(await members()).toBe(2);

    // It did send something else, but it didn't answer.
    const ghostClosed = new Promise((r) => ghost.on("close", r));
    for (let i = 0; i < 4; i++) {
      const again = isAsked(healthy);
      beat();
      await again;
      await isHeard(healthy);
      await ghostClosed;
    }
    while ((await members()) > 1) await new Promise((r) => setTimeout(r, 5));
    expect(healthy.readyState).toBe(WebSocket.OPEN);
    expect(await members()).toBe(1);
  });
});

describe("client error reports", () => {
  async function withLog(opts: Partial<Parameters<typeof buildApp>[0]> = {}) {
    const lines: string[] = [];
    const app = await start(undefined, {
      logger: { level: "info", stream: { write: (l: string) => void lines.push(l) } },
      ...opts,
    });
    return { app, lines };
  }
  const report = {
    message: "Cannot read properties of null (reading 'games') at /r/K7QP2M/stats/QW5u",
    stack:
      "TypeError: Cannot read properties of null\n    at Filled (https://knurl.example.com/assets/index-abc.js:1:2)",
    route: "/r/:code/stats/:id",
    version: "1a2b3c4",
  };

  it("logs the message, stack, route pattern, version and user agent, and nothing else", async () => {
    const { app, lines } = await withLog();
    const res = await app.inject({
      method: "POST",
      url: "/api/client-errors",
      headers: { "user-agent": "Mozilla/5.0 (TV)", "x-forwarded-for": "203.0.113.9" },
      payload: { ...report, playerName: "Ann", extra: "x" },
    });
    expect(res.statusCode).toBe(204);
    const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === "client error");
    expect(logged).toHaveLength(1);
    expect(logged[0]!.clientError).toEqual({
      message: "Cannot read properties of null (reading 'games') at /r/:code/stats/:id",
      stack: report.stack,
      route: "/r/:code/stats/:id",
      version: "1a2b3c4",
      userAgent: "Mozilla/5.0 (TV)",
    });
    // Nothing about the request itself: no addresses, no URL, no unknown fields.
    const all = lines.join("\n");
    expect(all).not.toMatch(/203\.0\.113\.9|127\.0\.0\.1|remoteAddress|K7QP2M|QW5u|Ann/);
  });

  it("caps the size: long fields are cut, and a body over 16 KB is refused", async () => {
    const { app, lines } = await withLog();
    const long = await app.inject({
      method: "POST",
      url: "/api/client-errors",
      headers: { "user-agent": "u".repeat(1000) },
      payload: { ...report, message: "m".repeat(3000), stack: "s".repeat(9000) },
    });
    expect(long.statusCode).toBe(204);
    const e = (JSON.parse(lines.find((l) => l.includes('"client error"'))!) as { clientError: Record<string, string> })
      .clientError;
    expect(e.message).toHaveLength(500);
    expect(e.stack).toHaveLength(2000);
    expect(e.userAgent).toHaveLength(300);
    const huge = await app.inject({
      method: "POST",
      url: "/api/client-errors",
      payload: { ...report, stack: "s".repeat(20 * 1024) },
    });
    expect(huge.statusCode).toBe(413);
    expect((await app.inject({ method: "POST", url: "/api/client-errors", payload: { nope: 1 } })).statusCode).toBe(
      400,
    );
  });

  it("limits reports per address, counting an IPv6 /64 as one address", async () => {
    const { app } = await withLog({ clientErrorsPerMinute: 3 });
    let n = 0;
    // A different message each time, so the repeat window does not hide anything.
    const post = (ip: string) =>
      app.inject({
        method: "POST",
        url: "/api/client-errors",
        headers: { "x-forwarded-for": ip },
        payload: { ...report, message: `error ${++n}` },
      });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await post("198.51.100.1")).statusCode);
    expect(codes).toEqual([204, 204, 204, 429, 429]);
    expect((await post("198.51.100.2")).statusCode).toBe(204);
    // Three addresses in one /64 share a budget; the next /64 has its own.
    const v6 = [];
    for (const host of ["1", "2", "abcd", "ffff"]) v6.push((await post(`2001:db8:1:2::${host}`)).statusCode);
    expect(v6).toEqual([204, 204, 204, 429]);
    expect((await post("2001:db8:1:3::1")).statusCode).toBe(204);
  });

  it("logs at most 20 reports and 48 KB a minute from everyone together", async () => {
    let t = 0;
    const { app, lines } = await withLog({ now: () => t });
    let n = 0;
    // The largest report a client can make: every field at its cap, a new message each time.
    const post = (ip: string) =>
      app.inject({
        method: "POST",
        url: "/api/client-errors",
        headers: { "x-forwarded-for": ip, "user-agent": "u".repeat(300) },
        payload: { ...report, message: `${++n}`.padEnd(500, "m"), stack: "s".repeat(2000) },
      });
    const codes = [];
    for (let i = 0; i < 30; i++) codes.push((await post(`198.51.100.${i}`)).statusCode);
    const logged = lines.filter((l) => l.includes('"client error"'));
    const bytes = logged.reduce(
      (sum, l) => sum + JSON.stringify((JSON.parse(l) as { clientError: unknown }).clientError).length,
      0,
    );
    // At about 2.9 KB a report the byte budget binds before the count: a worst case of about 70 MB a day.
    expect(logged.length).toBeLessThan(20);
    expect(bytes).toBeLessThanOrEqual(48 * 1024);
    expect(codes.filter((c) => c === 429).length).toBe(30 - logged.length);
    // Small reports stop at 20.
    t += 60_000;
    const small = [];
    for (let i = 0; i < 25; i++) {
      small.push(
        (
          await app.inject({
            method: "POST",
            url: "/api/client-errors",
            headers: { "x-forwarded-for": `198.51.101.${i}` },
            payload: { ...report, message: `small ${i}` },
          })
        ).statusCode,
      );
    }
    expect(small.filter((c) => c === 204)).toHaveLength(20);
  });

  it("logs the same error once per 10 minutes, then with how often it repeated", async () => {
    let t = 0;
    const { app, lines } = await withLog({ now: () => t });
    const post = (ip: string) =>
      app.inject({ method: "POST", url: "/api/client-errors", headers: { "x-forwarded-for": ip }, payload: report });
    for (let i = 0; i < 4; i++) expect((await post(`198.51.100.${i}`)).statusCode).toBe(204);
    const logged = () =>
      lines
        .filter((l) => l.includes('"client error"'))
        .map((l) => (JSON.parse(l) as { clientError: { repeated?: number } }).clientError);
    expect(logged()).toHaveLength(1);
    t += 9 * 60_000;
    await post("198.51.100.9");
    expect(logged()).toHaveLength(1);
    t += 60_000;
    await post("198.51.100.10");
    expect(logged()).toHaveLength(2);
    expect(logged()[1]!.repeated).toBe(4);
    expect(logged()[0]!.repeated).toBeUndefined();
  });
});

describe("room creation limit", () => {
  it("counts an IPv6 /64 as one address", async () => {
    const app = await start(undefined, { roomsPerMinute: 2 });
    const post = (ip: string) => app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": ip } });
    expect((await post("2001:db8:5:6::1")).statusCode).toBe(201);
    expect((await post("2001:db8:5:6::2")).statusCode).toBe(201);
    expect((await post("2001:db8:5:6:1:2:3:4")).statusCode).toBe(429);
    expect((await post("2001:db8:5:7::1")).statusCode).toBe(201);
  });
});

describe("request log", () => {
  async function logged(opts: Partial<Parameters<typeof buildApp>[0]> = {}) {
    const lines: string[] = [];
    const app = await start(undefined, {
      logger: { level: "info", stream: { write: (l: string) => void lines.push(l) } },
      ...opts,
    });
    const requests = () =>
      lines.map((l) => JSON.parse(l) as { req?: Record<string, unknown> }).flatMap((l) => (l.req ? [l.req] : []));
    return { app, lines, requests };
  }

  it("keeps only the network of a client address, and no port", async () => {
    const { app, lines, requests } = await logged();
    await app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": "203.0.113.9" } });
    await app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": "2001:db8:abcd:12::99" } });
    expect(requests()).toEqual([
      { method: "POST", url: "/api/rooms", remoteAddress: "203.0.113.0/24" },
      { method: "POST", url: "/api/rooms", remoteAddress: "2001:db8:abcd::/48" },
    ]);
    expect(lines.join("\n")).not.toMatch(/203\.0\.113\.9|2001:db8:abcd:12|remotePort|127\.0\.0\.1/);
  });

  it("replaces room codes, player ids and names in logged paths", async () => {
    const { app, lines, requests } = await logged();
    const code = await createRoom(app);
    await app.inject({ url: `/api/rooms/${code}/stats/${playerId("Ann Smith")}` });
    await app.inject({ url: `/api/rooms/${code}/players/Ann%20Smith/stats?from=link` });
    await app.inject({ url: `/api/rooms/${code}` });
    await app.inject({ url: `/api/rooms/${code}/games/g_0123456789ab` });
    await app.inject({ url: `/r/${code}/games` });
    // A hand-typed game id can be anything, a name included.
    await app.inject({ url: `/r/${code}/games/AnnSmith` });
    expect(requests().map((r) => r.url)).toEqual([
      "/api/rooms",
      "/api/rooms/:code/stats/:id",
      "/api/rooms/:code/players/:name/stats",
      "/api/rooms/:code",
      "/api/rooms/:code/games/:id",
      "/r/:code/games",
      "/r/:code/games/:id",
    ]);
    expect(lines.join("\n")).not.toContain(code);
    expect(lines.join("\n")).not.toMatch(/Ann|from=link|QW5u/);
  });

  it("logs paths of any other shape without their contents", async () => {
    const { app, lines, requests } = await logged();
    const code = await createRoom(app);
    await app.inject({ url: "/api/nothing/8NJFT7" });
    await app.inject({ url: `/api/rooms/${code}/nope/Ann` });
    await app.inject({ url: `/R/${code.toLowerCase()}/remote` });
    await app.inject({ url: "/assets/index-abc123.js" });
    expect(requests().map((r) => r.url)).toEqual([
      "/api/rooms",
      "(other path)",
      "(other path)",
      "(other path)",
      "/assets/index-abc123.js",
    ]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`8NJFT7|Ann|${code}`, "i"));
  });

  it("leaves addresses out, or logs them in full, when configured", async () => {
    const none = await logged({ logClientAddress: "none" });
    await none.app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(none.requests()).toEqual([{ method: "POST", url: "/api/rooms" }]);
    const full = await logged({ logClientAddress: "full" });
    await full.app.inject({ method: "POST", url: "/api/rooms", headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(full.requests()).toEqual([{ method: "POST", url: "/api/rooms", remoteAddress: "203.0.113.9" }]);
  });
});
