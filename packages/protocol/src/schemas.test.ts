import { describe, expect, it } from "vitest";
import {
  GAME_ERROR_CODES,
  gameState,
  newGame,
  playerStats,
  throwDart,
  takeout,
  windowState,
  type Segment,
  type X01State,
} from "@knurl/rules";
import {
  fromSnapshot,
  isOtherProtocolHello,
  parseClientMessage,
  parseServerMessage,
  ROLE_COMMANDS,
  toSnapshot,
} from "./index";

describe("client messages", () => {
  it("parses hello and upper-cases the room code", () => {
    const r = parseClientMessage(JSON.stringify({ type: "hello", protocol: 1, room: "abcd12", role: "remote" }));
    expect(r).toEqual({ ok: true, value: { type: "hello", protocol: 1, room: "ABCD12", role: "remote" } });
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
    ["wrong protocol", { type: "hello", protocol: 2, room: "ABCD", role: "remote" }],
    ["bad role", { type: "hello", protocol: 1, room: "ABCD", role: "referee" }],
    ["bad room", { type: "hello", protocol: 1, room: "a b", role: "remote" }],
    [
      "seven players",
      { type: "game.start", config: { kind: "cricket", players: ["1", "2", "3", "4", "5", "6", "7"] } },
    ],
    ["empty name", { type: "game.start", config: { kind: "cricket", players: [" "] } }],
    ["twelve legs", { type: "game.start", config: { kind: "cricket", players: ["A"], legs: 12 } }],
    ["dart index 3", { type: "correct", turn: 0, index: 3, dart: { segment: "S1" } }],
    ["confidence above 1", { type: "throw", dart: { segment: "S1", confidence: 2 } }],
    ["x without y", { type: "throw", dart: { segment: "S1", x: 3 } }],
    ["y without x", { type: "throw", dart: { segment: "S1", y: 3 } }],
  ])("rejects %s", (_, msg) => {
    const r = parseClientMessage(typeof msg === "string" ? msg : JSON.stringify(msg));
    expect(r.ok).toBe(false);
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

  it("only lets the camera throw and take out", () => {
    expect(ROLE_COMMANDS.camera).toEqual(["throw", "takeout"]);
    expect(ROLE_COMMANDS.remote).toContain("correct");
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

  it("validates server messages", () => {
    expect(parseServerMessage(JSON.stringify({ type: "error", code: "forbidden", message: "no" })).ok).toBe(true);
    expect(parseServerMessage(JSON.stringify({ type: "error", code: "oops", message: "no" })).ok).toBe(false);
  });

  it("recognises a hello from a page built for another protocol version", () => {
    expect(isOtherProtocolHello(JSON.stringify({ type: "hello", protocol: 0, room: "ABCD", role: "remote" }))).toBe(
      true,
    );
    expect(isOtherProtocolHello(JSON.stringify({ type: "hello", protocol: 1, room: "ABCD", role: "remote" }))).toBe(
      false,
    );
    expect(isOtherProtocolHello(JSON.stringify({ type: "throw", protocol: 0 }))).toBe(false);
    expect(isOtherProtocolHello("not json")).toBe(false);
  });
});
