import { describe, expect, it } from "vitest";
import { gameState, type CricketState, type GameLog } from "./index";
import { cricket, play } from "./test-helpers";

const st = (log: GameLog) => gameState(log) as CricketState;
const T20 = 5; // index of 20 in CRICKET_TARGETS
const BULL = 6;

describe("Cricket", () => {
  it("counts marks and caps them at three", () => {
    const s = st(play(cricket(), "S20 D20 S15"));
    expect(s.marks[0]![T20]).toBe(3);
    expect(s.marks[0]![0]).toBe(1);
    expect(s.turns[0]!.darts.map((d) => d.marks)).toEqual([1, 2, 1]);
  });

  it("scores extra marks while an opponent is open", () => {
    const s = st(play(cricket(), "T20 T20"));
    expect(s.points).toEqual([60, 0]);
    expect(s.turns[0]!.scored).toBe(60);
  });

  it("scores nothing on a number every opponent has closed", () => {
    const s = st(play(cricket(), "T20 | T20 | S20"));
    expect(s.points).toEqual([0, 0]);
  });

  it("ignores numbers below 15 and misses", () => {
    const s = st(play(cricket(), "T14 MISS S1"));
    expect(s.marks[0]!.every((m) => m === 0)).toBe(true);
  });

  it("counts the bull as one mark for SB and two for DB, worth 25", () => {
    const s = st(play(cricket(), "SB DB DB"));
    expect(s.marks[0]![BULL]).toBe(3);
    expect(s.points[0]).toBe(50);
  });

  it("gives points to open opponents in cut-throat", () => {
    const s = st(play(cricket(["A", "B", "C"], "cutthroat"), "T20 | T20 | S1 | S20"));
    expect(s.points).toEqual([0, 0, 20]);
    const t = st(play(cricket(["A", "B", "C"], "cutthroat"), "T20 S20"));
    expect(t.points).toEqual([0, 20, 20]);
  });

  it("wins when all numbers are closed and the player leads on points", () => {
    const s = st(play(cricket(), "T20 T19 T18 | S1 | T17 T16 T15 | S1 | SB SB SB"));
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
  });

  it("does not win while behind on points", () => {
    const behind = "T20 T19 T18 | T15 T15 T15 | T17 T16 T15 | S1 | SB SB SB";
    const s = st(play(cricket(), behind));
    expect(s.points).toEqual([0, 90]);
    expect(s.finished).toBe(false);
  });

  it("lets a single player win by closing everything", () => {
    const s = st(play(cricket(["Solo"]), "T20 T19 T18 | T17 T16 T15 | DB SB"));
    expect(s.winner).toBe(0);
  });

  it("declares a closed player the winner when another player's dart makes them lowest (cut-throat)", () => {
    // A closes everything but trails C (45 vs 0). B then scores 60 on 20 for C, leaving A lowest.
    const script = [
      "S1 S1 S1",
      "S1 S1 S1",
      "T15 T15 S1", // C gives A and B 45 each
      "T20 T19 T18",
      "S1 S1 S1",
      "S1 S1 S1",
      "T17 T16 T15",
      "S1 S1 S1",
      "S1 S1 S1",
      "DB SB S1", // A has closed all, but 45 > C's 0: no win yet
      "T20 T20", // B closes 20 and scores 60 for C, the only player open on 20
    ].join(" | ");
    const s = st(play(cricket(["A", "B", "C"], "cutthroat"), script));
    expect(s.points).toEqual([45, 45, 60]);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
    expect(s.turns[s.turnIndex]!.player).toBe(1);
    expect(s.turns[s.turnIndex]!.win).toBe(true);
  });

  it("wins in cut-throat with the lowest score", () => {
    const s = st(play(cricket(["A", "B"], "cutthroat"), "T20 T20 T19 | S1 | T18 T17 T16 | S1 | T15 DB SB"));
    expect(s.points).toEqual([0, 60]);
    expect(s.winner).toBe(0);
  });
});
