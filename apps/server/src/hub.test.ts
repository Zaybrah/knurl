import { describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, ServerMessageSchemaV0, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { engineStats, gameState, MAX_TURNS_PER_GAME, maxTurnsPerLeg, roundPosition } from "@knurl/rules";
import { CLOSE, Hub, ROOM_COMMANDS_PER_SECOND } from "./hub";
import { Store } from "./store";

/** Drives the hub without sockets. */
function connect(hub: Hub) {
  const inbox: ServerMessage[] = [];
  const session = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
  return {
    inbox,
    session,
    send: (m: ClientMessageInput) => session.message(JSON.stringify(m)),
    errors: () => inbox.filter((m) => m.type === "error"),
    lastState: () => inbox.filter((m) => m.type === "state").at(-1) as Extract<ServerMessage, { type: "state" }>,
  };
}

function setup(options: ConstructorParameters<typeof Hub>[1] = {}) {
  const store = new Store(":memory:");
  const hub = new Hub(store, options);
  const room = hub.createRoom();
  const join = (role: "remote" | "scoreboard" | "camera" = "remote") => {
    const c = connect(hub);
    c.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role });
    return c;
  };
  return { store, hub, room, join };
}

const cricket: ClientMessageInput = { type: "game.start", config: { kind: "cricket", players: ["Ann", "Bob"] } };

/**
 * The heaviest match the limits allow: 6-player Cricket, 2 legs of 295 turns, then a current leg at the
 * 900-turn cap (1,490 turns in all). Every filler dart has a board position, stored to 0.1 mm. `now`: turns in the
 * current leg.
 */
function capLog(earlierLegs = 2, now = maxTurnsPerLeg(6)) {
  const players = ["A", "B", "C", "D", "E", "F"];
  // Spread over the whole board (radius 225 mm), with as many digits as a stored position can have.
  const filler = (i: number) =>
    [0, 1, 2].map((k) => ({
      segment: "S1" as const,
      x: roundPosition(224.95 * Math.sin(i * 1.7 + k) - 0.01),
      y: roundPosition(224.95 * Math.cos(i * 1.3 + k) - 0.01),
    }));
  const turns: {
    segment: "S1" | "T20" | "T19" | "T18" | "T17" | "T16" | "T15" | "DB" | "SB";
    x?: number;
    y?: number;
  }[][] = [];
  for (let leg = 0; leg < earlierLegs; leg++) {
    for (let i = 0; i < 47 * 6; i++) turns.push(filler(turns.length));
    // The leg's first thrower closes everything over three visits; the others keep missing.
    const closing = [
      [{ segment: "T20" }, { segment: "T19" }, { segment: "T18" }],
      [{ segment: "T17" }, { segment: "T16" }, { segment: "T15" }],
      [{ segment: "DB" }, { segment: "SB" }],
    ] as const;
    closing.forEach((visit, v) => {
      turns.push(visit.map((d) => ({ ...d })));
      if (v < 2) for (let i = 0; i < 5; i++) turns.push(filler(turns.length));
    });
  }
  for (let i = 0; i < now - 1; i++) turns.push(filler(turns.length));
  turns.push([]);
  return { config: { kind: "cricket" as const, players, mode: "standard" as const, legs: 5 }, turns };
}

/**
 * How long each takes, in ms: the fastest of many times, one after the other. So a busy computer hardly counts, and what is
 * left of that slows them all down.
 */
function fastest(...work: (() => void)[]): number[] {
  const best = work.map(() => Infinity);
  for (let round = 0; round < 20; round++)
    work.forEach((run, i) => {
      const from = performance.now();
      run();
      best[i] = Math.min(best[i]!, performance.now() - from);
    });
  return best;
}

const bytes = (m: unknown) => new TextEncoder().encode(JSON.stringify(m)).length;
it("has no boards in a room for one home", () => {
  const { join } = setup();
  const c = join();
  const config = { kind: "x01" as const, players: ["Ann", "Bob"], startScore: 501 };
  c.send({ type: "game.start", config: { ...config, boards: [1, 2] } });
  c.send({ type: "game.start", config: { ...config, boards: [1, 1] } });
  expect(c.errors()).toMatchObject([{ code: "invalid-config" }, { code: "invalid-config" }]);
  expect(c.lastState().game).toBeNull();
  c.send({ type: "game.start", config });
  expect(c.lastState().game!.config).not.toHaveProperty("boards");
});

describe("Hub limits", () => {
  it("caps the number of turns in a game", () => {
    const { join } = setup({ maxTurns: 5, maxGameTurns: 1000, roomBurst: 1e9 });
    const c = join();
    c.send(cricket);
    for (let i = 0; i < 10; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(5);
    expect(c.errors().map((e) => e.type === "error" && e.code)).toContain("game-too-long");
    c.send({ type: "throw", dart: { segment: "T20" } });
    expect(c.lastState().game?.turns[4]).toEqual([{ segment: "T20" }]);
  });

  it("caps turns per leg, so a long match can keep going leg after leg", () => {
    const { join } = setup({ maxTurns: 4, maxGameTurns: 100, roomBurst: 1e9 });
    const c = join();
    c.send({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 40, legs: 3 } });
    for (let i = 0; i < 6; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(4);
    expect(c.errors().map((e) => e.type === "error" && e.message)).toContain("A leg can have at most 4 turns");
    // Turns alternate Ann, Bob, Ann, Bob: Bob is up and checks out, winning leg 1.
    c.send({ type: "throw", dart: { segment: "D20" } });
    expect(c.lastState().game?.summary.legsWon).toEqual([0, 1]);
    // A new leg starts with its own allowance of turns.
    for (let i = 0; i < 4; i++) c.send({ type: "takeout" });
    // Leg 2 started at turn 4, and only its turns are sent.
    expect(c.lastState().game?.firstTurn).toBe(4);
    expect(c.lastState().game?.turns).toHaveLength(4);
    expect(c.lastState().game?.summary.leg).toBe(1);
  });

  it("lets a leg of six players go on that stood still at 300 turns before an update", () => {
    const { store, room, join } = setup();
    const { config, turns } = capLog(0);
    store.startGame(room, "g_before", { config, turns: turns.slice(0, 300) }, null);
    const c = join();
    c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(301);
    expect(c.errors()).toEqual([]);
  });

  it("stops a leg of six players at 900 turns", () => {
    const { store, room, join } = setup();
    store.startGame(room, "g_full", capLog(0), null);
    const c = join();
    c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(900);
    expect(c.errors().map((e) => e.type === "error" && e.message)).toEqual(["A leg can have at most 900 turns"]);
  });

  it("still bounds the whole match", () => {
    const { join } = setup({ maxTurns: 50, maxGameTurns: 6, roomBurst: 1e9 });
    const c = join();
    c.send(cricket);
    for (let i = 0; i < 10; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(6);
    expect(c.errors().map((e) => e.type === "error" && e.message)).toContain("A game can have at most 6 turns");
  });

  it("keeps the default leg cap cheap: 300 turns of commands stay fast", () => {
    const { join } = setup({ burst: 1e9, roomBurst: 1e9 });
    const c = join();
    c.send(cricket);
    const start = performance.now();
    for (let i = 0; i < 400; i++) c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(300);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("rate-limits messages per connection and refills over time", () => {
    let t = 0;
    const { join } = setup({ burst: 5, messagesPerSecond: 2, now: () => t });
    const c = join(); // hello uses one token
    c.send(cricket);
    for (let i = 0; i < 6; i++) c.send({ type: "throw", dart: { segment: "S1" } });
    const limited = c.errors().filter((e) => e.type === "error" && e.code === "rate-limited");
    expect(limited).toHaveLength(1);
    expect(c.lastState().game?.turns[0]).toHaveLength(3);
    t += 1000; // two more tokens
    c.send({ type: "takeout" });
    expect(c.lastState().game?.turns).toHaveLength(2);
  });
});

describe("Hub persistence", () => {
  it("keeps an abandoned finished game dismissed after the room reloads", () => {
    const { join } = setup();
    const a = join();
    a.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 2, outMode: "straight" } });
    a.send({ type: "throw", dart: { segment: "S2" } });
    expect(a.lastState().game?.summary.finished).toBe(true);
    a.send({ type: "game.abandon" });
    expect(a.lastState().game).toBeNull();
    a.session.close(); // last member leaves: the room is dropped from memory
    const b = join();
    expect(b.lastState().game).toBeNull();
  });

  it("does not bring back an older finished game when an active one is abandoned", () => {
    const { join } = setup();
    const a = join();
    a.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 2, outMode: "straight" } });
    a.send({ type: "throw", dart: { segment: "S2" } });
    a.send(cricket);
    a.send({ type: "game.abandon" });
    a.session.close();
    expect(join().lastState().game).toBeNull();
  });

  it("keeps seq increasing across a room reload", () => {
    let t = 1_000;
    const { join } = setup({ now: () => t });
    const a = join();
    a.send(cricket);
    a.send({ type: "throw", dart: { segment: "T20" } });
    const before = a.lastState().seq;
    a.session.close();
    t += 5;
    const b = join();
    expect(b.lastState().seq).toBeGreaterThan(before);
  });

  it("leaves the room unchanged when saving fails", () => {
    const { store, join } = setup();
    const a = join();
    a.send(cricket);
    a.send({ type: "throw", dart: { segment: "T20" } });
    const saved = store.updateGame.bind(store);
    store.updateGame = () => {
      throw new Error("disk full");
    };
    expect(() => a.send({ type: "throw", dart: { segment: "T19" } })).toThrow("disk full");
    store.updateGame = saved;
    a.send({ type: "throw", dart: { segment: "S1" } });
    expect(a.lastState().game?.turns[0]).toEqual([{ segment: "T20" }, { segment: "S1" }]);
  });
});

describe("Hub cost bounds", () => {
  it("shares one command budget across everyone in a room", () => {
    let t = 0;
    const { join } = setup({ burst: 1e9, roomBurst: 4, roomCommandsPerSecond: 2, now: () => t });
    const a = join();
    const b = join();
    a.send(cricket); // 1
    a.send({ type: "throw", dart: { segment: "S1" } }); // 2
    b.send({ type: "throw", dart: { segment: "S1" } }); // 3
    b.send({ type: "throw", dart: { segment: "S1" } }); // 4
    b.send({ type: "takeout" }); // over budget
    expect(b.errors().map((e) => e.type === "error" && e.code)).toContain("rate-limited");
    expect(b.lastState().game?.turns).toHaveLength(1);
    t += 1000; // two more for the room
    a.send({ type: "takeout" });
    expect(a.lastState().game?.turns).toHaveLength(2);
  });

  it("bounds the work that one full room can ask for, even at the match cap", () => {
    /** A room with this game in it, and a dart that is thrown and taken back there: two commands. */
    const play = (log: ReturnType<typeof capLog>) => {
      const { store, room, join } = setup({ burst: 1e9, roomBurst: 1e9 });
      store.startGame(room, "g_big", log, null);
      const c = join();
      const twoCommands = () => {
        c.send({ type: "throw", dart: { segment: "S20" } });
        c.send({ type: "undo" });
      };
      return { c, twoCommands };
    };
    const log = capLog();
    expect(log.turns.length).toBeLessThanOrEqual(MAX_TURNS_PER_GAME);
    const full = play(log);
    expect(full.c.lastState().game?.summary.leg).toBe(2);
    expect(full.c.lastState().game?.turns).toHaveLength(maxTurnsPerLeg(6));

    // The state is cached per log, so a command replays the log at most twice.
    const before = engineStats.replays;
    for (let i = 0; i < 20; i++) full.twoCommands();
    const replaysPerCommand = (engineStats.replays - before) / 40;
    expect(replaysPerCommand).toBeGreaterThan(0);
    expect(replaysPerCommand).toBeLessThanOrEqual(2);
    // With the room budget, that is so many turns a second.
    expect(ROOM_COMMANDS_PER_SECOND * replaysPerCommand * log.turns.length).toBeLessThanOrEqual(30_000);

    const quarter = play(capLog(0, Math.round(log.turns.length / 4)));
    const workOutOnce = () => {
      gameState({ ...log, turns: [...log.turns] });
      JSON.stringify(log.turns);
    };
    const [big, small, once] = fastest(full.twoCommands, quarter.twoCommands, workOutOnce) as [number, number, number];
    // Four times as many turns take about four times as long. If the work grew with their square, it would be 16 times.
    expect(big / small).toBeLessThan(8);
    // A command replays the log, writes it and tells it, and does nothing else that is heavy.
    expect(big / 2 / once).toBeLessThan(5);
    expect(full.c.errors()).toEqual([]);
    expect(quarter.c.errors()).toEqual([]);
  });

  it("sends a state whose size does not grow with the match, even at the cap", () => {
    const size = (earlierLegs: number) => {
      const { store, room, join } = setup();
      store.startGame(room, `g_${earlierLegs}`, capLog(earlierLegs), null);
      const c = join();
      // A real broadcast: the state after a command, as every member of the room receives it.
      c.send({ type: "throw", dart: { segment: "S20", x: 1.25, y: -160.5 } });
      const state = c.lastState();
      expect(state.cause?.command.type).toBe("throw");
      return bytes(state);
    };
    const first = size(0);
    const atCap = size(2);
    // Two earlier legs of 295 turns add only their results and totals, not their darts.
    expect(atCap - first).toBeLessThan(1024);
    // The current leg at its 900-turn cap, with a position on every dart, stays under 110 KB (about 101 KB).
    expect(atCap).toBeLessThan(110 * 1024);
  });

  it("gives a device that joins mid-match the same state as the others", () => {
    const { store, room, join } = setup();
    store.startGame(room, "g_join", capLog(2), null);
    const a = join();
    a.send({ type: "throw", dart: { segment: "T20" } });
    const b = join();
    expect(b.lastState().game).toEqual(a.lastState().game);
    expect(b.lastState().game?.firstTurn).toBe(2 * 295);
    expect(b.lastState().game?.legs).toEqual([
      { winner: 0, turns: 295 },
      { winner: 1, turns: 295 },
    ]);
  });
});

describe("Hub and pages from before protocol 1", () => {
  const hello0 = (room: string) => JSON.stringify({ type: "hello", protocol: 0, room, role: "scoreboard" });

  it("answers in messages protocol 0 accepts: its lobby without the old scores, and a lasting reload notice", () => {
    vi.useFakeTimers();
    try {
      const { hub, room, join } = setup({ legacyNoticeMs: 3000 });
      const live = join();
      live.send(cricket);
      live.send({ type: "throw", dart: { segment: "T20" } });
      const old = connect(hub);
      old.session.message(hello0(room.toLowerCase()));
      // Every message passes the protocol 0 schema, so the old page renders it.
      for (const m of old.inbox) expect(ServerMessageSchemaV0.safeParse(m).success, JSON.stringify(m)).toBe(true);
      expect(old.inbox.map((m) => m.type)).toEqual(["welcome", "state", "error"]);
      expect(old.inbox[0]).toMatchObject({ protocol: 0, room });
      // No game: the old page shows its lobby, not frozen scores from before the update.
      expect(old.inbox[1]).toMatchObject({ type: "state", game: null });
      expect(old.inbox[2]).toMatchObject({ code: "bad-message", message: "Knurl was updated. Reload this page." });
      // The old page clears an error after 4 s; repeating every 3 s keeps it showing.
      vi.advanceTimersByTime(9000);
      expect(old.errors()).toHaveLength(4);
      // It stays connected (no close, so no "Reconnecting"), but is not a member and gets no broadcasts.
      expect(old.session.joined).toBe(true);
      live.send({ type: "throw", dart: { segment: "T19" } });
      expect(old.inbox.filter((m) => m.type === "state")).toHaveLength(1);
      expect(live.inbox.filter((m) => m.type === "members").at(-1)).toMatchObject({ members: [expect.anything()] });
      // Its commands are refused with the same notice, and change nothing.
      old.session.message(JSON.stringify({ type: "throw", dart: { segment: "S1" } }));
      expect(old.errors().at(-1)).toMatchObject({ message: "Knurl was updated. Reload this page." });
      expect(live.lastState().game?.turns[0]).toEqual([{ segment: "T20" }, { segment: "T19" }]);
      // Closing stops the notices.
      old.session.close();
      const count = old.errors().length;
      vi.advanceTimersByTime(30_000);
      expect(old.errors()).toHaveLength(count);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([1, PROTOCOL_VERSION + 1])(
    "still closes a hello for any other version (%i) with 4426, which pages from protocol 1 on understand",
    (protocol) => {
      const { hub, room } = setup();
      const closes: number[] = [];
      const inbox: unknown[] = [];
      const s = hub.open({ send: (m) => inbox.push(m), close: (code) => void closes.push(code) });
      s.message(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
      expect(closes).toEqual([CLOSE.outdated]);
      expect(inbox).toEqual([expect.objectContaining({ message: "Knurl was updated. Reload this page." })]);
    },
  );
});

describe("Hub visits entered as totals", () => {
  const x01: ClientMessageInput = {
    type: "game.start",
    config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501 },
  };
  const expectAt = (game: string, turn: number, darts: number, after?: string) => ({
    game,
    turn,
    darts,
    ...(after && { after }),
  });

  it("queues a visit and the takeout after it, counting the visit's darts, and saves it", () => {
    const { join, store, hub, room } = setup();
    const phone = join();
    phone.send(x01);
    const game = phone.lastState().game!.id;
    phone.send({ type: "visit", op: "v1", visit: { total: 100, darts: 3 }, expect: expectAt(game, 0, 0) });
    expect(phone.lastState().game?.turns).toEqual([{ total: 100, darts: 3 }]);
    expect(phone.lastState().game?.summary).toMatchObject({ scores: [401, 501], turnClosed: true });
    phone.send({ type: "takeout", op: "t1", expect: expectAt(game, 0, 3, "v1") });
    expect(phone.lastState().game?.summary.currentPlayer).toBe(1);
    // Sent again after a lost connection: confirmed, not applied twice.
    phone.send({ type: "visit", op: "v1", visit: { total: 100, darts: 3 }, expect: expectAt(game, 0, 0) });
    expect(phone.inbox.at(-1)).toEqual({ type: "ack", op: "v1" });
    expect(store.getGame(game)?.log.turns).toEqual([{ total: 100, darts: 3 }, []]);
    expect(hub.roomInfo(room)?.game?.log.turns).toEqual([{ total: 100, darts: 3 }, []]);
  });

  it("refuses an impossible total with the reason, and a visit into a turn that has darts", () => {
    const { join } = setup();
    const phone = join();
    phone.send(x01);
    phone.send({ type: "visit", id: "a", visit: { total: 179, darts: 3 } });
    expect(phone.errors().at(-1)).toMatchObject({
      code: "invalid-visit",
      id: "a",
      message: "No three darts score 179",
    });
    phone.send({ type: "throw", dart: { segment: "T20" } });
    phone.send({ type: "visit", id: "b", visit: { total: 60, darts: 3 } });
    expect(phone.errors().at(-1)).toMatchObject({ code: "invalid-visit", id: "b" });
    expect(phone.lastState().game?.turns).toEqual([[{ segment: "T20" }]]);
  });

  it("refuses a queued visit when another device threw first", () => {
    const { join } = setup();
    const phone = join();
    const camera = join("camera");
    phone.send(x01);
    const game = phone.lastState().game!.id;
    camera.send({ type: "throw", dart: { segment: "S20" } });
    phone.send({ type: "visit", id: "v", op: "v", visit: { total: 60, darts: 3 }, expect: expectAt(game, 0, 0) });
    expect(phone.errors().at(-1)).toMatchObject({ code: "game-moved", id: "v" });
    camera.send({ type: "visit", id: "c", visit: { total: 60, darts: 3 } });
    expect(camera.errors().at(-1)).toMatchObject({ code: "forbidden", id: "c" });
  });
});
describe("Hub board positions", () => {
  it("stores and broadcasts positions to 0.1 mm, the echoed command included", () => {
    const { join } = setup();
    const a = join();
    const b = join();
    a.send(cricket);
    a.send({ type: "throw", dart: { segment: "T20", x: 1.23456789, y: -102.98765 } });
    const state = b.lastState();
    expect(state.game?.turns[0]).toEqual([{ segment: "T20", x: 1.2, y: -103 }]);
    expect(state.cause?.command).toMatchObject({ type: "throw", dart: { segment: "T20", x: 1.2, y: -103 } });
    a.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20", x: -0.04999, y: -150.05001 } });
    expect(b.lastState().game?.turns[0]).toEqual([{ segment: "S20", x: -0, y: -150.1 }]);
  });
});

describe("Hub queued commands", () => {
  const expectAt = (game: string, turn: number, darts: number, after?: string) => ({
    game,
    turn,
    darts,
    ...(after && { after }),
  });

  it("applies an op once; sent again it is confirmed with ack and changes nothing", () => {
    const { join } = setup();
    const a = join();
    const b = join();
    a.send(cricket);
    const game = a.lastState().game!.id;
    a.send({ type: "throw", id: "op1", op: "op1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    expect(a.lastState().cause?.command).toMatchObject({ op: "op1" });
    const states = b.inbox.filter((m) => m.type === "state").length;
    a.send({ type: "throw", id: "op1", op: "op1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    expect(a.inbox.at(-1)).toEqual({ type: "ack", op: "op1" });
    expect(b.inbox.filter((m) => m.type === "state")).toHaveLength(states);
    expect(b.lastState().game?.turns[0]).toEqual([{ segment: "T20" }]);
  });

  it("refuses a camera's dart or takeout that crossed another device's Next", () => {
    const { join } = setup();
    const phone = join();
    const camera = join("camera");
    phone.send(cricket);
    const game = phone.lastState().game!.id;
    camera.send({ type: "throw", id: "c1", op: "c1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    // The remote's Next lands first; the camera's takeout and a late dart were made for turn 0.
    phone.send({ type: "takeout" });
    camera.send({ type: "takeout", id: "c2", op: "c2", expect: expectAt(game, 0, 1, "c1") });
    expect(camera.errors().at(-1)).toMatchObject({ code: "game-moved", id: "c2" });
    camera.send({ type: "throw", id: "c3", op: "c3", dart: { segment: "S5" }, expect: expectAt(game, 0, 1, "c1") });
    expect(camera.errors().at(-1)).toMatchObject({ code: "game-moved", id: "c3" });
    expect(camera.lastState().game?.summary).toMatchObject({ turnIndex: 1, currentPlayer: 1 });
    expect(camera.lastState().game?.turns.at(-1)).toEqual([]);
  });
  it("refuses a command whose position moved on, with its id, and applies one that still fits", () => {
    const { join } = setup();
    const phone = join();
    const camera = join("camera");
    phone.send(cricket);
    const game = phone.lastState().game!.id;
    // Made when the visit had no darts, but another device threw first.
    camera.send({ type: "throw", dart: { segment: "S20" } });
    phone.send({ type: "throw", id: "q1", op: "q1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    expect(phone.errors().at(-1)).toMatchObject({ code: "game-moved", id: "q1" });
    expect(phone.lastState().game?.turns[0]).toEqual([{ segment: "S20" }]);
    phone.send({ type: "throw", id: "q2", op: "q2", dart: { segment: "T19" }, expect: expectAt(game, 0, 1) });
    phone.send({ type: "takeout", id: "q3", op: "q3", expect: expectAt(game, 0, 2) });
    expect(phone.lastState().game?.summary.turnIndex).toBe(1);
    // Another game id is never a fit.
    phone.send({ type: "takeout", id: "q4", op: "q4", expect: expectAt("g_other", 1, 0) });
    expect(phone.errors().at(-1)).toMatchObject({ code: "game-moved", id: "q4" });
  });

  it("refuses everything queued after a refused command, even where its position fits again", () => {
    const { join } = setup();
    const phone = join();
    const camera = join("camera");
    phone.send(cricket);
    const game = phone.lastState().game!.id;
    phone.send({ type: "throw", dart: { segment: "T20" } });
    // Kept offline: two darts after T20. Meanwhile another device scores the second dart.
    camera.send({ type: "throw", dart: { segment: "S1" } });
    phone.send({ type: "throw", id: "a", op: "a", dart: { segment: "T19" }, expect: expectAt(game, 0, 1) });
    // Its position (two darts in the visit) holds again, but it was made on top of the refused T19.
    phone.send({
      type: "throw",
      id: "b",
      op: "b",
      dart: { segment: "T18" },
      expect: { ...expectAt(game, 0, 2), after: "a" },
    });
    expect(phone.errors().map((e) => e.type === "error" && [e.code, e.id])).toEqual([
      ["game-moved", "a"],
      ["game-moved", "b"],
    ]);
    expect(phone.lastState().game?.turns[0]).toEqual([{ segment: "T20" }, { segment: "S1" }]);
    // After an applied command, the next one goes in.
    phone.send({ type: "throw", id: "c", op: "c", dart: { segment: "T17" }, expect: expectAt(game, 0, 2) });
    phone.send({ type: "takeout", id: "d", op: "d", expect: { ...expectAt(game, 0, 3), after: "c" } });
    expect(phone.lastState().game?.summary.turnIndex).toBe(1);
  });

  it("tells a rejoining phone which of its pending ops were applied, even after the room emptied", () => {
    const { hub, join, room } = setup();
    const a = join();
    a.send(cricket);
    const game = a.lastState().game!.id;
    a.send({ type: "throw", id: "x1", op: "x1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    // The phone loses its connection before it sees the result; it was alone, so the room leaves memory.
    a.session.close();
    expect(hub.liveRooms()).not.toContain(room);
    const b = connect(hub);
    b.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", pending: ["x1", "x2"] });
    expect(b.lastState().applied).toEqual(["x1"]);
    expect(b.lastState().game?.turns[0]).toEqual([{ segment: "T20" }]);
    // Sending x1 again is harmless.
    b.send({ type: "throw", id: "x1", op: "x1", dart: { segment: "T20" }, expect: expectAt(game, 0, 0) });
    expect(b.inbox.at(-1)).toEqual({ type: "ack", op: "x1" });
    expect(b.lastState().game?.turns[0]).toEqual([{ segment: "T20" }]);
  });

  it("joins with any number of pending ops: the last 64 are checked, older ones are acked when resent", () => {
    const { hub, join, room } = setup({ roomBurst: 1e9, burst: 1e9 });
    const a = join();
    a.send(cricket);
    for (let i = 0; i < 65; i++) a.send({ type: "takeout", op: `p${i}` });
    const ops = Array.from({ length: 65 }, (_, i) => `p${i}`);
    const b = connect(hub);
    b.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", pending: ops });
    expect(b.inbox.map((m) => m.type)).toEqual(["welcome", "members", "state"]);
    expect(b.lastState().applied).toEqual(ops.slice(1));
    b.send({ type: "takeout", op: "p0" });
    expect(b.inbox.at(-1)).toEqual({ type: "ack", op: "p0" });
  });

  it("knows an op applied in the previous game, as the winning dart before a rematch", () => {
    const { hub, join, room } = setup();
    const a = join();
    a.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 40 } });
    const first = a.lastState().game!.id;
    a.send({ type: "throw", id: "w1", op: "w1", dart: { segment: "D20" }, expect: expectAt(first, 0, 0) });
    expect(a.lastState().game?.summary.finished).toBe(true);
    // The answer is lost; meanwhile the TV starts a rematch.
    a.session.close();
    const tv = join("scoreboard");
    tv.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 40 } });
    const phone = connect(hub);
    phone.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", pending: ["w1"] });
    expect(phone.lastState().applied).toEqual(["w1"]);
    phone.send({ type: "throw", id: "w1", op: "w1", dart: { segment: "D20" }, expect: expectAt(first, 0, 0) });
    expect(phone.inbox.at(-1)).toEqual({ type: "ack", op: "w1" });
    expect(phone.errors()).toHaveLength(0);
  });

  it("recognises an op only in the room where it was applied", () => {
    const one = setup();
    const roomB = one.hub.createRoom();
    const a = one.join();
    a.send(cricket);
    a.send({ type: "throw", op: "shared", dart: { segment: "T20" } });
    const b = connect(one.hub);
    b.send({ type: "hello", protocol: PROTOCOL_VERSION, room: roomB, role: "remote", pending: ["shared"] });
    expect(b.lastState().applied).toEqual([]);
    b.send(cricket);
    b.send({ type: "throw", op: "shared", dart: { segment: "S5" } });
    expect(b.lastState().game?.turns[0]).toEqual([{ segment: "S5" }]);
    expect(b.inbox.some((m) => m.type === "ack")).toBe(false);
  });
  it("remembers the last 128 ops of a game", () => {
    const { hub, join, room } = setup({ roomBurst: 1e9, burst: 1e9 });
    const a = join();
    a.send(cricket);
    for (let i = 0; i < 129; i++) a.send({ type: "takeout", op: `t${i}` });
    const b = connect(hub);
    b.send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", pending: ["t0", "t1", "t128"] });
    expect(b.lastState().applied).toEqual(["t1", "t128"]);
  });
});

describe("Hub ping", () => {
  it("answers ping with pong, before and after joining, without touching the game", () => {
    const { hub, join } = setup();
    const lone = connect(hub);
    lone.session.message(JSON.stringify({ type: "ping" }));
    expect(lone.inbox).toEqual([{ type: "pong" }]);
    const a = join();
    a.send(cricket);
    const states = a.inbox.filter((m) => m.type === "state").length;
    a.session.message(JSON.stringify({ type: "ping" }));
    expect(a.inbox.at(-1)).toEqual({ type: "pong" });
    expect(a.inbox.filter((m) => m.type === "state")).toHaveLength(states);
  });
});
