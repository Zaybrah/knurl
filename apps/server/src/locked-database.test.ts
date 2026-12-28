/**
 * The database can't be written for a while: another program holds it, or the disk is full. Whoever asks something then gets
 * an error. But where nobody asks (a connection that closes, a timer, the clean-up) an error that nobody catches would stop
 * the server, for every room.
 */
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { gameState, segmentAt } from "@knurl/rules";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { buildApp } from "./app";
import { CameraVisits } from "./cameras/camera-visits";
import { COMPUTER_MS, FULL_TURN_MS, Hub, LOOK_AGAIN_MS, OTHER_HOME_SAYS_MS, TRY_AGAIN_MS } from "./hub";
import { matchRoutes } from "./match-routes";
import { WAITS_MS } from "./matches";
import { Store } from "./store";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const HOUR = 60 * 60_000;

function database(now?: () => number) {
  const dir = mkdtempSync(join(tmpdir(), "knurl-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "knurl.db");
  const store = new Store(path, now);
  cleanup.push(() => store.close());
  const { db } = store as unknown as { db: DatabaseSync };
  // Otherwise each write waits for 5 seconds.
  db.exec("PRAGMA busy_timeout = 10");
  /** Another program holds it. Returns how to let go. */
  const lock = () => {
    const other = new DatabaseSync(path);
    other.exec("BEGIN IMMEDIATE");
    let isHeld = true;
    const unlock = () => {
      if (isHeld) other.close();
      isHeld = false;
    };
    cleanup.push(unlock);
    return unlock;
  };
  return { store, db, lock };
}

describe("in a room", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup(options: ConstructorParameters<typeof Hub>[1] = {}) {
    const { store, db, lock } = database(() => Date.now());
    const errors: unknown[] = [];
    const onTimerError = (e: unknown) => errors.push(e);
    const hub = new Hub(store, { matches: store.matches, burst: 1e9, roomBurst: 1e9, onTimerError, ...options });
    const enter = (room: string, role: string, key?: string) => {
      const inbox: ServerMessage[] = [];
      const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => undefined });
      const send = (m: object) => s.message(JSON.stringify(m));
      send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, moves: true, ...(key && { key }) });
      const members = () => inbox.filter((m) => m.type === "members").at(-1)!.members;
      return { inbox, send, members, leave: () => s.close() };
    };
    store.createRoom("HOME");
    const now = (room: string) => gameState(store.currentGame(room)!.log);
    return { store, db, lock, errors, enter, now };
  }
  const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501 };

  /** Two cameras see a dart. One of them sees it come out, and waits for the other one. */
  const waiting = (g: ReturnType<typeof setup>) => {
    const [remote, a, b] = [g.enter("HOME", "remote"), g.enter("HOME", "camera"), g.enter("HOME", "camera")];
    remote.send({ type: "game.start", config });
    for (const [c, id] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      c.send({ type: "camera.status", status: "watching", view: id });
      const dart = { segment: segmentAt(0, -103), x: 0, y: -103 };
      c.send({ type: "throw", source: "m", dart, view: { id, visit: 1, dart: 1 } });
    }
    a.send({ type: "takeout", view: { id: "a", visit: 1 } });
    expect(g.now("HOME").turnIndex).toBe(0);
    return { remote, a, b };
  };

  it("a camera leaves for which a visit was waiting", () => {
    const g = setup();
    const { remote, a, b } = waiting(g);
    const unlock = g.lock();
    expect(() => b.leave()).not.toThrow();
    expect(g.errors).toHaveLength(1);
    // For the others it is gone all the same.
    expect(remote.members()).toHaveLength(2);
    expect(g.now("HOME").turnIndex).toBe(0);
    unlock();
    // The next message is a moment to look again.
    a.send({ type: "camera.status", status: "watching", view: "a" });
    expect(g.now("HOME").turnIndex).toBe(1);
  });

  it("a visit has waited long enough", () => {
    const g = setup();
    const { a } = waiting(g);
    const unlock = g.lock();
    expect(() => vi.advanceTimersByTime(6000)).not.toThrow();
    expect(g.errors).toHaveLength(1);
    expect(g.now("HOME").turnIndex).toBe(0);
    unlock();
    a.send({ type: "camera.status", status: "watching", view: "a" });
    expect(g.now("HOME").turnIndex).toBe(1);
  });

  it("the computer tries again after a few seconds, and then plays on as usual", () => {
    const g = setup();
    const ann = g.enter("HOME", "remote");
    const computer = { players: ["Computer", "Ann"], computer: { player: 0, average: 40 } };
    ann.send({ type: "game.start", config: { ...config, ...computer } });
    const darts = () => g.now("HOME").turns[0]!.darts.length;
    const unlock = g.lock();
    const again = TRY_AGAIN_MS + COMPUTER_MS.first;
    expect(() => vi.advanceTimersByTime(COMPUTER_MS.first + again)).not.toThrow();
    expect([g.errors.length, darts()]).toEqual([2, 0]);
    unlock();
    vi.advanceTimersByTime(again - 1);
    expect(darts()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(darts()).toBe(1);
    vi.advanceTimersByTime(COMPUTER_MS.between - 1);
    expect(darts()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(darts()).toBe(2);
    vi.advanceTimersByTime(COMPUTER_MS.between + COMPUTER_MS.last);
    expect([g.now("HOME").turnIndex, g.errors.length]).toEqual([1, 2]);
    // Nothing goes on when everybody is gone.
    ann.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the computer goes on trying when even the room can't be looked up", () => {
    const g = setup();
    const ann = g.enter("HOME", "remote");
    const computer = { players: ["Computer", "Ann"], computer: { player: 0, average: 40 } };
    ann.send({ type: "game.start", config: { ...config, ...computer } });
    const unlock = g.lock();
    const boards = vi.spyOn(g.store.matches, "boards").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    // Its dart can't be saved, and then it can't see whether darts are still in the board.
    expect(() => vi.advanceTimersByTime(COMPUTER_MS.first + TRY_AGAIN_MS)).not.toThrow();
    expect(g.errors).toMatchObject([{ message: "database is locked" }, { message: "disk I/O error" }]);
    boards.mockRestore();
    unlock();
    vi.advanceTimersByTime(TRY_AGAIN_MS + COMPUTER_MS.first);
    expect([g.now("HOME").turns[0]!.darts.length, g.errors.length]).toEqual([1, 2]);
    ann.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a list of devices goes out without what it says about a match, and hardly ever asks for that", () => {
    const g = setup();
    const [remote, camera] = [g.enter("HOME", "remote"), g.enter("HOME", "camera")];
    const waitingAt = vi.spyOn(g.store.matches, "waitingAt").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    const status = () => remote.members().find((m) => m.role === "camera")?.camera?.status;
    for (const now of ["watching", "no-board", "watching"]) {
      camera.send({ type: "camera.status", status: now, view: "a" });
      expect(status()).toBe(now);
    }
    // Nothing about a match changes by that, so a room for one home isn't touched by it.
    expect(waitingAt).not.toHaveBeenCalled();
    const tv = g.enter("HOME", "scoreboard");
    expect([remote.members().length, tv.members().length]).toEqual([3, 3]);
    expect(g.errors).toMatchObject([{ message: "disk I/O error" }]);
    camera.leave();
    expect(remote.members()).toHaveLength(2);
    expect(waitingAt).toHaveBeenCalledTimes(1);
  });

  it("the own room looks again for its match by itself after that failed, at most once a minute", () => {
    const g = setup();
    const { link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { link: string };
    g.store.matches.goHome("MATCH");
    const [ann, camera] = [g.enter("HOME", "remote"), g.enter("HOME", "camera")];
    const waiting = () => {
      const last = ann.inbox.filter((m) => m.type === "members").at(-1);
      return last?.type === "members" ? last.waiting : undefined;
    };
    let sees = false;
    /** Something else changes, so everybody gets the list. */
    const list = () => {
      sees = !sees;
      camera.send({ type: "camera.status", status: sees ? "watching" : "no-board", view: "a" });
    };
    expect(waiting()).toEqual({ connected: false });

    const waitingAt = vi.spyOn(g.store.matches, "waitingAt").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    // It fails just when Bob comes in.
    const bob = g.store.matches.join("MATCH", link, "Bob's board") as { key: string };
    g.enter("MATCH", "remote", bob.key);
    expect([waiting(), waitingAt.mock.calls.length]).toEqual([undefined, 1]);
    vi.advanceTimersByTime(LOOK_AGAIN_MS - 1);
    list();
    expect(waitingAt).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    list();
    list();
    expect([waiting(), waitingAt.mock.calls.length]).toEqual([undefined, 2]);
    waitingAt.mockRestore();
    vi.advanceTimersByTime(LOOK_AGAIN_MS);
    list();
    expect(waiting()).toEqual({ name: "Bob's board", connected: true });
    // And then it asks no more.
    const again = vi.spyOn(g.store.matches, "waitingAt");
    vi.advanceTimersByTime(LOOK_AGAIN_MS);
    list();
    expect(again).not.toHaveBeenCalled();
  });

  it("a full turn between two homes tries again too, and goes over once", () => {
    const g = setup();
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    g.store.matches.join("MATCH", link, "Bob's board");
    const ann = g.enter("MATCH", "remote", key);
    ann.send({ type: "game.start", config: { ...config, boards: [1, 2] }, follows: null });
    for (const segment of ["S1", "S5", "S20"]) ann.send({ type: "throw", dart: { segment } });
    const unlock = g.lock();
    expect(() => vi.advanceTimersByTime(FULL_TURN_MS)).not.toThrow();
    expect([g.errors.length, g.now("MATCH").turnIndex]).toEqual([1, 0]);
    unlock();
    vi.advanceTimersByTime(TRY_AGAIN_MS);
    expect(g.now("MATCH").turnIndex).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect([g.errors.length, g.now("MATCH").turnIndex]).toEqual([1, 1]);
  });

  it("somebody pressed Next in the meantime: then it doesn't end the next turn", () => {
    const g = setup();
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    g.store.matches.join("MATCH", link, "Bob's board");
    const ann = g.enter("MATCH", "remote", key);
    ann.send({ type: "game.start", config: { ...config, boards: [1, 2] }, follows: null });
    for (const segment of ["S1", "S5", "S20"]) ann.send({ type: "throw", dart: { segment } });
    const unlock = g.lock();
    vi.advanceTimersByTime(FULL_TURN_MS);
    unlock();
    ann.send({ type: "takeout" });
    vi.advanceTimersByTime(60_000);
    expect(g.now("MATCH").turnIndex).toBe(1);
  });

  it("something else fails just after it was saved: that never ends the turn of the other home", () => {
    let fails = false;
    const g = setup({
      onGame: () => {
        if (fails) throw new Error("no more memory");
      },
    });
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    g.store.matches.join("MATCH", link, "Bob's board");
    const ann = g.enter("MATCH", "remote", key);
    ann.send({ type: "game.start", config: { ...config, boards: [1, 2] }, follows: null });
    for (const segment of ["S1", "S5", "S20"]) ann.send({ type: "throw", dart: { segment } });
    fails = true;
    expect(() => vi.advanceTimersByTime(FULL_TURN_MS)).not.toThrow();
    fails = false;
    expect(g.now("MATCH").turnIndex).toBe(1);
    // She takes her turn back, and looks at it. It waits for Next.
    ann.send({ type: "undo" });
    vi.advanceTimersByTime(60_000);
    expect(g.now("MATCH").turnIndex).toBe(0);
    ann.send({ type: "takeout" });
    vi.advanceTimersByTime(60_000);
    expect(g.now("MATCH").turnIndex).toBe(1);
  });

  it("nor when that is before anybody heard of the new turn", () => {
    const g = setup();
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    g.store.matches.join("MATCH", link, "Bob's board");
    const ann = g.enter("MATCH", "remote", key);
    ann.send({ type: "game.start", config: { ...config, boards: [1, 2] }, follows: null });
    for (const segment of ["S1", "S5", "S20"]) ann.send({ type: "throw", dart: { segment } });
    const broken = vi.spyOn(CameraVisits.prototype, "changed").mockImplementation(() => {
      throw new Error("something that nobody thought of");
    });
    vi.advanceTimersByTime(FULL_TURN_MS);
    broken.mockRestore();
    vi.advanceTimersByTime(60_000);
    expect([g.errors.length, g.now("MATCH").turnIndex]).toEqual([1, 1]);
  });

  it("the other home leaves a match, or comes in", () => {
    const g = setup();
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    const bob = g.store.matches.join("MATCH", link, "Bob's board") as { key: string };
    const [ann, his] = [g.enter("MATCH", "remote", key), g.enter("MATCH", "remote", bob.key)];
    const unlock = g.lock();
    expect(() => his.leave()).not.toThrow();
    expect(g.errors).toHaveLength(1);
    expect(ann.members()).toHaveLength(1);
    unlock();
    ann.send({ type: "game.start", config: { ...config, boards: [1, 2] }, follows: null });
    expect(g.now("MATCH").turnIndex).toBe(0);
    // When he was last there is only remembered: he gets in without it.
    const seen = vi.spyOn(g.store.matches, "seen").mockImplementation(() => {
      throw new Error("database is locked");
    });
    expect(g.enter("MATCH", "remote", bob.key).members()).toHaveLength(2);
    seen.mockRestore();
  });

  it("a device asks for a board: the question moves on, and stays when the yes fails", () => {
    const g = setup();
    const { key, link } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
    g.store.matches.join("MATCH", link, "Bob's board");
    const [ann, phone] = [g.enter("MATCH", "remote", key), g.enter("MATCH", "remote")];
    phone.send({ type: "board.ask", board: 2 });
    const boards = vi.spyOn(g.store.matches, "boards").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    expect(() => vi.advanceTimersByTime(OTHER_HOME_SAYS_MS)).not.toThrow();
    boards.mockRestore();
    // After 5 seconds, and after 2 minutes.
    expect(g.errors).toHaveLength(2);

    const { clientId: to } = phone.members().find((m) => m.asks)!;
    const yes = { type: "board.answer", to, board: 2, yes: true };
    const unlock = g.lock();
    expect(() => ann.send(yes)).toThrow("database is locked");
    unlock();
    // Her page connects again after an error, and shows the question that is still there.
    ann.leave();
    const again = g.enter("MATCH", "remote", key);
    expect(again.members().find((m) => m.asks)).toMatchObject({ clientId: to, asks: { board: 2, from: 1 } });
    again.send(yes);
    expect(phone.inbox.filter((m) => m.type === "match")).toHaveLength(1);
  });

  it("the first home has waited for 12 hours, and its TV only says that it is there", () => {
    const g = setup();
    const { key } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string };
    const tv = g.enter("MATCH", "scoreboard", key);
    vi.advanceTimersByTime(WAITS_MS);
    const unlock = g.lock();
    expect(() => tv.send({ type: "ping" })).not.toThrow();
    expect([g.errors.length, tv.inbox.at(-1)]).toEqual([1, { type: "pong" }]);
    unlock();
    tv.send({ type: "ping" });
    expect(tv.inbox.slice(-2)).toEqual([{ type: "match" }, { type: "pong" }]);
  });

  it("nothing can be read either, when a device leaves", () => {
    const g = setup();
    const { key } = g.store.matches.create("HOME", "MATCH", "Ann's board") as { key: string };
    const devices = [g.enter("MATCH", "remote", key), g.enter("MATCH", "remote"), g.enter("HOME", "remote")];
    const stays = g.enter("HOME", "remote");
    const computer = { players: ["Computer", "Ann"], computer: { player: 0, average: 40 } };
    stays.send({ type: "game.start", config: { ...config, ...computer } });
    // Which room has boards is remembered, but not for ever.
    (g.store.matches as unknown as { cached: Map<string, unknown> }).cached.clear();
    const broken = vi.spyOn(g.db, "prepare").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    for (const d of devices) expect(() => d.leave()).not.toThrow();
    broken.mockRestore();
    expect(g.enter("MATCH", "remote", key).members()).toHaveLength(1);
  });
});

it("a connection that closes never stops the server, whatever goes wrong then", async () => {
  const { store } = database();
  store.createRoom("HOME");
  let fails = false;
  const now = () => {
    if (fails) throw new Error("something that nobody thought of");
    return Date.now();
  };
  const app = await buildApp({ store, now });
  cleanup.push(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "HOME", role: "remote" }));
  await new Promise((r) => ws.once("message", r));
  // An error that nobody catches ends the process. Here it is only counted.
  const others = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  const uncaught = vi.fn();
  process.on("uncaughtException", uncaught);
  fails = true;
  ws.terminate();
  await new Promise((r) => setTimeout(r, 100));
  fails = false;
  process.removeAllListeners("uncaughtException");
  for (const listener of others) process.on("uncaughtException", listener);
  expect(uncaught).not.toHaveBeenCalled();
  expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
});

it("a request about a match gets an error that says nothing about the database, and works later", async () => {
  const { store, lock } = database();
  const app = await buildApp({ store, twoHomes: true });
  cleanup.push(() => app.close());
  store.createRoom("HOME");
  const ask = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/matches${url}`, payload });
  const made = (await ask("", { home: "HOME", name: "Ann" })).json<{ room: string; key: string; link: string }>();
  const all = [
    ["", { home: "HOME", name: "Ann" }],
    ["/join", { ...made, name: "Bob" }],
    ["/home", made],
    ["/back", { home: "HOME" }],
    ["/stop", made],
  ] as const;
  const unlock = lock();
  for (const [url, payload] of all) {
    const answer = await ask(url, payload);
    expect([url, answer.statusCode, answer.json()]).toEqual([url, 500, { error: "The server couldn't do that" }]);
  }
  unlock();
  expect((await ask("/join", { ...made, name: "Bob" })).statusCode).toBe(200);
});

it("the other home gets its key when it joins, or can join again: the link works only once", async () => {
  const { store, db } = database();
  const errors: unknown[] = [];
  const hub = new Hub(store, { matches: store.matches, onTimerError: (e) => errors.push(e) });
  const app = Fastify();
  cleanup.push(() => app.close());
  const gate = { allowsKey: () => true, wrongKey: () => undefined };
  await app.register(matchRoutes, { store, hub, gate: () => gate, mayAsk: () => true, mayMakeRoom: () => true });
  for (const home of ["HOME", "BOBS"]) store.createRoom(home);
  const { link } = store.matches.create("HOME", "MATCH", "Ann") as { link: string };
  const { key } = store.matches.create("BOBS", "BOBSM", "Bob") as { key: string };
  const tryToJoin = async () => {
    const payload = { room: "MATCH", link, name: "Bob", leaves: { room: "BOBSM", key } };
    const answer = await app.inject({ method: "POST", url: "/join", payload });
    return [answer.statusCode, Object.keys(answer.json<object>())];
  };
  // Only closing his own match fails, after he has joined this one.
  db.exec("CREATE TRIGGER full BEFORE DELETE ON match_keys BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  expect(await tryToJoin()).toEqual([500, ["error"]]);
  expect(store.matches.isClosed("BOBSM")).toBe(false);
  db.exec("DROP TRIGGER full");

  const s = hub.open({ send: () => undefined, close: () => undefined });
  s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "MATCH", role: "remote" }));
  // And only telling the others fails.
  const boards = vi.spyOn(store.matches, "boards").mockImplementation(() => {
    throw new Error("disk I/O error");
  });
  expect(await tryToJoin()).toEqual([200, ["key"]]);
  boards.mockRestore();
  expect([errors.length, store.matches.isClosed("BOBSM")]).toEqual([1, true]);
});

describe("cleaning up the rooms that nobody used", () => {
  it("doesn't keep the server from starting, doesn't stop it later, and is done as soon as it can", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    cleanup.push(() => void vi.useRealTimers());
    const { store, lock } = database(() => 0);
    store.createRoom("OLD");
    const unlock = lock();
    const lines: string[] = [];
    const app = await buildApp({ store, logger: { stream: { write: (line: string) => void lines.push(line) } } });
    cleanup.push(() => app.close());
    await app.ready();
    expect(() => vi.advanceTimersByTime(HOUR)).not.toThrow();
    expect(store.roomExists("OLD")).toBe(true);
    expect(lines.filter((l) => l.includes("cleaning up the idle rooms failed"))).toHaveLength(2);
    expect((await app.inject({ url: "/healthz" })).statusCode).toBe(200);
    unlock();
    vi.advanceTimersByTime(HOUR);
    expect(store.roomExists("OLD")).toBe(false);
  });
});
