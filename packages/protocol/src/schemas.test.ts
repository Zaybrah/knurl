import { describe, expect, it } from "vitest";
import {
  GAME_ERROR_CODES,
  checkoutTargets,
  enterVisit,
  gameState,
  newGame,
  playerStats,
  suggestCheckout,
  throwDart,
  takeout,
  windowState,
  type CheckoutConfig,
  type Segment,
  type X01State,
} from "@knurl/rules";
import {
  fromSnapshot,
  isOtherProtocolHello,
  parseClientMessage,
  parseServerMessage,
  PROTOCOL_VERSION,
  CauseSchema,
  ROLE_COMMANDS,
  toSnapshot,
} from "./index";

describe("client messages", () => {
  it("parses hello and upper-cases the room code", () => {
    const hello = { type: "hello", protocol: PROTOCOL_VERSION, room: "abcd12", role: "remote" };
    const r = parseClientMessage(JSON.stringify(hello));
    expect(r).toEqual({ ok: true, value: { ...hello, room: "ABCD12" } });
  });

  it("parses a throw with coordinates and defaults the source to manual", () => {
    const r = parseClientMessage(JSON.stringify({ type: "throw", dart: { segment: "T20", x: 1.5, y: -102 } }));
    expect(r.ok && r.value).toEqual({ type: "throw", dart: { segment: "T20", x: 1.5, y: -102 }, source: "manual" });
  });

  it("fills in game config defaults", () => {
    const r = parseClientMessage(
      JSON.stringify({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501 } }),
    );
    expect(r.ok && r.value).toEqual({
      type: "game.start",
      config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
    });
    const c = parseClientMessage(JSON.stringify({ type: "game.start", config: { kind: "cricket", players: ["A"] } }));
    expect(c.ok && c.value.type === "game.start" && c.value.config).toEqual({
      kind: "cricket",
      players: ["A"],
      mode: "standard",
      legs: 1,
    });
  });

  it.each([
    ["not json", "{"],
    ["unknown type", { type: "dance" }],
    ["bad segment", { type: "throw", dart: { segment: "T21" } }],
    ["old protocol", { type: "hello", protocol: 1, room: "ABCD", role: "remote" }],
    ["bad role", { type: "hello", protocol: PROTOCOL_VERSION, room: "ABCD", role: "referee" }],
    ["bad room", { type: "hello", protocol: PROTOCOL_VERSION, room: "a b", role: "remote" }],
    [
      "seven players",
      { type: "game.start", config: { kind: "cricket", players: ["1", "2", "3", "4", "5", "6", "7"] } },
    ],
    ["empty name", { type: "game.start", config: { kind: "cricket", players: [" "] } }],
    ["twelve legs", { type: "game.start", config: { kind: "cricket", players: ["A"], legs: 12 } }],
    ["dart index 3", { type: "correct", turn: 0, index: 3, dart: { segment: "S1" } }],
    ["remove index 3", { type: "remove", turn: 0, index: 3 }],
    ["remove without a turn", { type: "remove", index: 0 }],
    ["was without darts", { type: "remove", turn: 0, index: 0, was: { game: "g", darts: [] } }],
    ["was with 4 darts", { type: "remove", turn: 0, index: 0, was: { game: "g", darts: ["S1", "S1", "S1", "S1"] } }],
    ["confidence above 1", { type: "throw", dart: { segment: "S1", confidence: 2 } }],
    ["x without y", { type: "throw", dart: { segment: "S1", x: 3 } }],
    ["y without x", { type: "throw", dart: { segment: "S1", y: 3 } }],
    ["visit over 180", { type: "visit", visit: { total: 181, darts: 3 } }],
    ["visit of 4 darts", { type: "visit", visit: { total: 60, darts: 4 } }],
    ["visit of 0 darts", { type: "visit", visit: { total: 0, darts: 0 } }],
    ["visit with bust false", { type: "visit", visit: { total: 0, darts: 3, bust: false } }],
  ])("rejects %s", (_, msg) => {
    const r = parseClientMessage(typeof msg === "string" ? msg : JSON.stringify(msg));
    expect(r.ok).toBe(false);
  });

  it("parses a visit entered as a total, with an op and expected position", () => {
    const msg = {
      type: "visit",
      op: "v1",
      visit: { total: 0, darts: 3, bust: true },
      expect: { game: "g", turn: 4, darts: 0 },
    };
    const r = parseClientMessage(JSON.stringify(msg));
    expect(r.ok && r.value).toEqual(msg);
    expect(ROLE_COMMANDS.scoreboard).toContain("visit");
    expect(ROLE_COMMANDS.remote).toContain("visit");
  });

  it("returns the request id of an invalid message so errors can echo it", () => {
    const r = parseClientMessage(JSON.stringify({ type: "throw", id: "42", dart: { segment: "T21" } }));
    expect(r).toMatchObject({ ok: false, id: "42" });
    const long = parseClientMessage(JSON.stringify({ type: "throw", id: "x".repeat(65), dart: { segment: "T21" } }));
    expect(long.ok === false && "id" in long).toBe(false);
    expect(parseClientMessage("[1]")).toEqual({ ok: false, error: expect.any(String) as string });
  });

  it("accepts every rules error code in server errors", () => {
    for (const code of GAME_ERROR_CODES) {
      expect(parseServerMessage(JSON.stringify({ type: "error", code, message: "x" })).ok).toBe(true);
    }
  });

  it("only lets the camera throw and take out, and a person on its page correct", () => {
    expect(ROLE_COMMANDS.camera).toEqual(["throw", "takeout", "correct", "remove"]);
    expect(parseClientMessage('{"type":"camera.status","status":"watching","view":"k1"}').ok).toBe(true);
    expect(parseClientMessage('{"type":"camera.status","status":"asleep"}').ok).toBe(false);
    expect(ROLE_COMMANDS.remote).toContain("correct");
  });
});

it("never tells pages of a change in words that an open page doesn't know", () => {
  const by = { clientId: "c", role: "remote" };
  const state = (command: object) =>
    parseServerMessage(JSON.stringify({ type: "state", seq: 1, game: null, cause: { command, by } }));
  // Those from before `remove`: each one that was open then would miss that state.
  const known = ["game.start", "game.abandon", "throw", "visit", "takeout", "correct", "undo"];
  expect(CauseSchema.options.map((o) => o.shape.type.value)).toEqual(known);
  expect(state({ type: "undo" }).ok).toBe(true);
  expect(state({ type: "remove", turn: 0, index: 0 }).ok).toBe(false);
});

describe("a game with the computer", () => {
  const start = (config: object) => parseClientMessage(JSON.stringify({ type: "game.start", config }));
  const x01 = { kind: "x01", players: ["Ann", "Computer 40"], startScore: 501 };
  const computer = { player: 1, average: 40 };

  it("says which player it is, and how good", () => {
    const r = start({ ...x01, computer });
    expect(r.ok && r.value.type === "game.start" && r.value.config).toMatchObject({ computer });
    if (!r.ok || r.value.type !== "game.start") throw new Error("not a game");
    const state = { type: "state", seq: 1, game: toSnapshot("g_1", newGame(r.value.config)) };
    const back = parseServerMessage(JSON.stringify(state));
    expect(back.ok && back.value.type === "state" && back.value.game?.config).toMatchObject({ computer });
  });

  it("doesn't mention a computer when there is none", () => {
    const r = start(x01);
    expect(r.ok && r.value.type === "game.start" && Object.keys(r.value.config)).not.toContain("computer");
  });

  it.each([
    ["too low", { player: 1, average: 19 }],
    ["too high", { player: 1, average: 101 }],
    ["without a level", { player: 1 }],
    ["a seventh player", { player: 6, average: 40 }],
  ])("is refused when it is %s", (_what, wrong) => {
    expect(start({ ...x01, computer: wrong }).ok).toBe(false);
  });

  it("can also be there in Cricket, and not in practice", () => {
    const r = start({ kind: "cricket", players: ["Ann", "Computer 40"], computer });
    expect(r.ok && r.value.type === "game.start" && r.value.config).toMatchObject({ kind: "cricket", computer });
    for (const kind of ["clock", "bobs27"]) {
      const practice = start({ kind, players: ["Ann", "Computer 40"], computer });
      expect(practice.ok && practice.value.type === "game.start" && practice.value.config).not.toHaveProperty(
        "computer",
      );
    }
  });
});

describe("snapshots", () => {
  it("round-trips a game through the wire form with a summary", () => {
    let log = newGame({ kind: "x01", players: ["A", "B"], startScore: 501, inMode: "straight", outMode: "double" });
    log = takeout(throwDart(log, { segment: "T20" }));
    const snap = toSnapshot("g1", log);
    expect(snap.summary).toEqual({
      turnIndex: 1,
      currentPlayer: 1,
      round: 1,
      turnClosed: false,
      finished: false,
      winner: null,
      scores: [441, 501],
      legsToWin: 1,
      leg: 0,
      legsWon: [0, 0],
      legWinner: null,
    });
    // A single leg is sent whole.
    expect(snap.firstTurn).toBe(0);
    expect(snap.turns).toEqual(gameState(log).log.turns);
    expect(snap.legs).toEqual([]);
    expect(snap.previous).toBeNull();
    const wire = parseServerMessage(JSON.stringify({ type: "state", seq: 3, game: snap }));
    expect(wire.ok).toBe(true);
  });

  it("sends only the current leg of a match, and the client derives the same state from it", () => {
    let log = newGame({
      kind: "x01",
      players: ["A", "B"],
      startScore: 40,
      inMode: "straight",
      outMode: "double",
      legs: 3,
    });
    // Leg 1: A misses, B checks out. Leg 2 (B first): B checks out. Leg 3 (A first): A throws one dart.
    for (const d of ["S20", "|", "D20", "|", "D20", "|", "S10"]) {
      log = d === "|" ? takeout(log) : throwDart(log, { segment: d as Segment });
    }
    const snap = toSnapshot("g2", log);
    expect(snap.firstTurn).toBe(3);
    expect(snap.turns).toEqual([[{ segment: "S10" }]]);
    expect(snap.legs).toEqual([
      { winner: 1, turns: 2 },
      { winner: 1, turns: 1 },
    ]);
    expect(snap.previous).toMatchObject({ turn: 2, player: 1, win: true });
    // Through JSON and the schema, as a client receives it.
    const wire = parseServerMessage(JSON.stringify({ type: "state", seq: 9, game: snap }));
    if (!wire.ok || wire.value.type !== "state" || !wire.value.game) throw new Error("not a state");
    const client = windowState(fromSnapshot(wire.value.game)) as X01State;
    const full = gameState(log) as X01State;
    expect(client.legsWon).toEqual([0, 2]);
    expect(client.remaining).toEqual(full.remaining);
    expect(client.currentPlayer).toBe(full.currentPlayer);
    expect(client.turnIndex).toBe(full.turnIndex);
    expect(client.previousTurn).toEqual(full.previousTurn);
    expect(playerStats(client).map((s) => s.threeDartAverage)).toEqual(
      playerStats(full).map((s) => s.threeDartAverage),
    );
  });

  it("parses practice games, with their defaults, and keeps Bob's 27 to one leg", () => {
    const clock = parseClientMessage(JSON.stringify({ type: "game.start", config: { kind: "clock", players: ["A"] } }));
    expect(clock.ok && clock.value.type === "game.start" && clock.value.config).toEqual({
      kind: "clock",
      players: ["A"],
      mode: "any",
      legs: 1,
    });
    const checkout = parseClientMessage(
      JSON.stringify({ type: "game.start", config: { kind: "checkout", players: ["A"], seed: 42 } }),
    );
    expect(checkout.ok && checkout.value.type === "game.start" && checkout.value.config).toEqual({
      kind: "checkout",
      players: ["A"],
      range: "low",
      rounds: 10,
      seed: 42,
      legs: 1,
    });
    const bobs = parseClientMessage(JSON.stringify({ type: "game.start", config: { kind: "bobs27", players: ["A"] } }));
    expect(bobs.ok && bobs.value.type === "game.start" && bobs.value.config).toEqual({
      kind: "bobs27",
      players: ["A"],
      legs: 1,
    });
    const checkouts = { kind: "practice", game: "checkouts", players: ["A"], seed: 42 };
    const parsed = (config: object) => {
      const m = parseClientMessage(JSON.stringify({ type: "game.start", config }));
      return m.ok && m.value.type === "game.start" && m.value.config;
    };
    expect(parsed(checkouts)).toEqual({ ...checkouts, range: "low", turns: 1, rounds: 10, legs: 1 });
    expect(parsed({ ...checkouts, range: "all", turns: 3 })).toMatchObject({ range: "all", turns: 3 });
    for (const game of ["121", "doubles", "high-score", "halve-it", "shanghai"])
      expect(parsed({ kind: "practice", game, players: ["A"] })).toEqual({
        ...{ kind: "practice", game, players: ["A"], legs: 1 },
      });
    for (const config of [
      { ...checkouts, turns: 4 },
      { ...checkouts, turns: 0 },
      { ...checkouts, legs: 2 },
      { kind: "practice", game: "checkouts", players: ["A"] },
      { kind: "practice", game: "from-later", players: ["A"] },
      { kind: "practice", game: "121", players: ["A"], legs: 2 },
      { kind: "checkout", players: ["A"], seed: 1, range: "all" },
      { kind: "bobs27", players: ["A"], legs: 2 },
      { kind: "clock", players: ["A"], mode: "quads" },
      { kind: "checkout", players: ["A"] },
      { kind: "checkout", players: ["A"], seed: 1, legs: 2 },
      { kind: "checkout", players: ["A"], seed: 1, rounds: 31 },
      { kind: "checkout", players: ["A"], seed: 1, range: "huge" },
    ]) {
      expect(parseClientMessage(JSON.stringify({ type: "game.start", config })).ok).toBe(false);
    }
  });

  it("sends a practice game's scores in the summary: targets done, or the Bob's 27 score", () => {
    let clock = newGame({ kind: "clock", players: ["A", "B"], mode: "any" });
    clock = throwDart(throwDart(clock, { segment: "S1" }), { segment: "S2" });
    expect(toSnapshot("c", clock).summary.scores).toEqual([2, 0]);
    const config: CheckoutConfig = { kind: "checkout", players: ["A", "B"], range: "low", rounds: 3, seed: 5 };
    const first = checkoutTargets(config)[0]!;
    let check = newGame(config);
    for (const d of suggestCheckout(first, 3, "double")!) check = throwDart(check, { segment: d });
    expect(toSnapshot("k", check).summary.scores).toEqual([1, 0]);
    let bobs = newGame({ kind: "bobs27", players: ["A"] });
    bobs = takeout(throwDart(bobs, { segment: "D1" }));
    const snap = toSnapshot("b", bobs);
    expect(snap.summary.scores).toEqual([29]);
    const wire = parseServerMessage(JSON.stringify({ type: "state", seq: 1, game: snap }));
    expect(wire.ok).toBe(true);
  });
  it("carries visits entered as totals, and the client derives the same state", () => {
    let log = newGame({ kind: "x01", players: ["A", "B"], startScore: 150, inMode: "straight", outMode: "double" });
    log = takeout(enterVisit(log, { total: 140, darts: 3 }));
    log = enterVisit(log, { total: 0, darts: 3, bust: true });
    const snap = toSnapshot("g3", log);
    expect(snap.turns).toEqual([
      { total: 140, darts: 3 },
      { total: 0, darts: 3, bust: true },
    ]);
    const wire = parseServerMessage(JSON.stringify({ type: "state", seq: 1, game: snap }));
    if (!wire.ok || wire.value.type !== "state" || !wire.value.game) throw new Error("not a state");
    const client = windowState(fromSnapshot(wire.value.game)) as X01State;
    expect(client.remaining).toEqual([10, 150]);
    expect(client.turns.map((t) => t.entered)).toEqual([
      { total: 140, darts: 3 },
      { total: 0, darts: 3, bust: true },
    ]);
  });

  it("validates server messages", () => {
    expect(parseServerMessage(JSON.stringify({ type: "error", code: "forbidden", message: "no" })).ok).toBe(true);
    expect(parseServerMessage(JSON.stringify({ type: "error", code: "oops", message: "no" })).ok).toBe(false);
  });

  it("recognises a hello from a page built for another protocol version", () => {
    expect(isOtherProtocolHello(JSON.stringify({ type: "hello", protocol: 0, room: "ABCD", role: "remote" }))).toBe(
      true,
    );
    expect(isOtherProtocolHello(JSON.stringify({ type: "hello", protocol: 1, room: "ABCD", role: "remote" }))).toBe(
      true,
    );
    const current = { type: "hello", protocol: PROTOCOL_VERSION, room: "ABCD", role: "remote" };
    expect(isOtherProtocolHello(JSON.stringify(current))).toBe(false);
    expect(isOtherProtocolHello(JSON.stringify({ type: "throw", protocol: 0 }))).toBe(false);
    expect(isOtherProtocolHello("not json")).toBe(false);
  });
});
