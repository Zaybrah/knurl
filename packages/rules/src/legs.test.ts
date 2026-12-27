import { describe, expect, it } from "vitest";
import type { GameError } from "./index";
import {
  correctDart,
  engineStats,
  gameState,
  newGame,
  playerStats,
  throwDart,
  undo,
  type GameLog,
  type X01State,
} from "./index";
import { cricket, play, x01 } from "./test-helpers";

const st = (log: GameLog) => gameState(log) as X01State;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as GameError).code;
  }
  return "no error";
};
const match = (players = ["A", "B"], legs = 2, startScore = 40) => x01(players, { startScore, legs });

describe("matches over several legs", () => {
  it("wins a leg, waits for a takeout, then starts the next leg with fresh scores and the next thrower", () => {
    let log = play(match(), "D20");
    let s = st(log);
    expect(s.legWinner).toBe(0);
    expect(s.legsWon).toEqual([1, 0]);
    expect(s.finished).toBe(false);
    expect(s.turnClosed).toBe(true);
    expect(s.remaining).toEqual([0, 40]);
    expect(code(() => throwDart(log, { segment: "S1" }))).toBe("turn-closed");

    log = play(log, "|");
    s = st(log);
    expect(s.leg).toBe(1);
    expect(s.currentPlayer).toBe(1); // B throws first in leg 2
    expect(s.remaining).toEqual([40, 40]);
    expect(s.round).toBe(1);
    expect(s.legWinner).toBeNull();
    expect(s.turnClosed).toBe(false);
  });

  it("ends the match when a player reaches the legs needed", () => {
    // Leg 1: A wins. Leg 2 (B first): B wins. Leg 3 (A first): A misses, B wins the match 2-1.
    const log = play(match(), "D20 | D20 | S20 S10 S5 | D20");
    const s = st(log);
    expect(s.legsWon).toEqual([1, 2]);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(1);
    expect(s.legWinner).toBe(1);
    expect(s.turns.map((t) => [t.leg, t.player])).toEqual([
      [0, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ]);
    expect(code(() => play(log, "|"))).toBe("game-finished");
  });

  it("rotates the first thrower through three players", () => {
    const log = play(match(["A", "B", "C"], 3), "D20 | D20 | D20 |");
    const s = st(log);
    expect(s.turns.map((t) => t.player)).toEqual([0, 1, 2, 0]);
    expect(s.legsWon).toEqual([1, 1, 1]);
    expect(s.leg).toBe(3);
  });

  it("undoes across the start of a leg", () => {
    let log = play(match(), "D20 |");
    log = undo(log); // undo the takeout: back to the won leg
    let s = st(log);
    expect(s.leg).toBe(0);
    expect(s.legWinner).toBe(0);
    log = undo(log); // undo the winning dart
    s = st(log);
    expect(s.legsWon).toEqual([0, 0]);
    expect(s.remaining).toEqual([40, 40]);
  });

  it("goes back to a leg that a correction takes the win from, without what was thrown after it", () => {
    const s = st(correctDart(play(match(), "D20 | S1 S5 S20 | T1"), 0, 0, { segment: "S20" }));
    expect(s.legsWon).toEqual([0, 0]);
    expect(s.turns).toHaveLength(1);
    expect(s.remaining).toEqual([20, 40]);
    // A stopped after the dart that seemed to win, so A has two left.
    expect(s).toMatchObject({ currentPlayer: 0, turnClosed: false, checkout: ["D10"] });
  });

  it("never gives the darts after a correction that wins the leg to the winner", () => {
    // B's D20 was entered as a miss, and A has thrown since. B starts the next leg.
    const won = correctDart(play(match(), "S1 S1 S1 | MISS MISS MISS | T1 S5"), 1, 2, { segment: "D20" });
    expect(st(won)).toMatchObject({ legWinner: 1, turnIndex: 1, turnClosed: true });
    const next = st(play(won, "|"));
    expect(next).toMatchObject({ leg: 1, currentPlayer: 1, remaining: [40, 40] });
    expect(next.turns.at(-1)!.darts).toEqual([]);
  });

  it("goes back to the leg's last turn when an earlier dart takes the win from it", () => {
    const s = st(correctDart(play(match(), "S20 | S1 S1 S1 | D10 | T5"), 0, 0, { segment: "S18" }));
    expect(s.turns.map((t) => [t.leg, t.player])).toEqual([
      [0, 0],
      [0, 1],
      [0, 0],
    ]);
    expect(s).toMatchObject({ remaining: [2, 37], turnClosed: false });
  });

  it("keeps the later turns when a correction doesn't change who won a leg", () => {
    const s = st(correctDart(play(match(), "S20 S1 S1 | S1 | D9 | S1 S2 S3 | S4"), 1, 0, { segment: "S5" }));
    expect(s.turns.map((t) => t.darts.length)).toEqual([3, 3, 1, 3, 1]);
    expect(s.legsWon).toEqual([1, 0]);
  });

  it("plays Cricket legs", () => {
    const close = "T20 T19 T18 | MISS MISS MISS | T17 T16 T15 | MISS MISS MISS | DB SB";
    const log = play({ ...cricket(), legs: 2 }, close + " |");
    const s = gameState(log);
    expect(s.legsWon).toEqual([1, 0]);
    expect(s.currentPlayer).toBe(1);
    expect(s.kind === "cricket" && s.marks.flat().every((m) => m === 0)).toBe(true);
  });

  it("adds up stats over the whole match", () => {
    const log = play(match(), "D20 | D20 | S20 S10 S5 | D20");
    const [a, b] = playerStats(gameState(log));
    expect(a!.legsWon).toBe(1);
    expect(b!.legsWon).toBe(2);
    expect(a!.darts).toBe(4);
    expect(a!.checkouts).toBe(1);
    expect(b!.checkouts).toBe(2);
    expect(b!.threeDartAverage).toBe(120);
  });

  it("validates the number of legs", () => {
    expect(code(() => newGame(match(["A"], 0)))).toBe("invalid-config");
    expect(code(() => newGame(match(["A"], 12)))).toBe("invalid-config");
    expect(code(() => newGame(match(["A"], 1.5)))).toBe("invalid-config");
    expect(gameState(newGame(match(["A"], 11))).legsToWin).toBe(11);
    expect(gameState(newGame(x01(["A"]))).legsToWin).toBe(1);
  });

  it("replays a log once, however often its state is asked for", () => {
    const played = play(match(), "D20 | S1");
    const log = { config: played.config, turns: played.turns }; // a new log object, not cached yet
    const before = engineStats.replays;
    const s = gameState(log);
    expect(gameState(log)).toBe(s);
    expect(gameState(s.log)).toBe(s);
    expect(engineStats.replays - before).toBe(1);
  });
});
