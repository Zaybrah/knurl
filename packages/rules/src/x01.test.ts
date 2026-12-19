import { describe, expect, it } from "vitest";
import type { GameError } from "./index";
import { correctDart, gameState, newGame, takeout, throwDart, undo, type X01State, type GameLog } from "./index";
import { play, x01 } from "./test-helpers";

const st = (log: GameLog) => gameState(log) as X01State;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as GameError).code;
  }
  return "no error";
};

describe("X01", () => {
  it("plays a nine-dart 501 leg between two players", () => {
    const log = play(x01(), "T20 T20 T20 | S1 S1 S1 | T20 T20 T20 | S5 S5 S5 | T20 T19 D12");
    const s = st(log);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
    expect(s.remaining).toEqual([0, 483]);
    expect(s.turns.filter((t) => t.player === 0).map((t) => t.scored)).toEqual([180, 180, 141]);
    expect(code(() => throwDart(log, { segment: "S1" }))).toBe("game-finished");
    expect(code(() => takeout(log))).toBe("game-finished");
  });

  it("rotates players and counts rounds", () => {
    let log = play(x01(["A", "B", "C"]), "S1 | S1 | S1 |");
    expect(st(log).currentPlayer).toBe(0);
    expect(st(log).round).toBe(2);
    log = play(log, "S1 |");
    expect(st(log).currentPlayer).toBe(1);
  });

  it("closes the turn after three darts and requires a takeout", () => {
    const log = play(x01(), "S20 S20 S20");
    const s = st(log);
    expect(s.turnClosed).toBe(true);
    expect(s.currentPlayer).toBe(0);
    expect(code(() => throwDart(log, { segment: "S1" }))).toBe("turn-closed");
  });

  it("busts when going below zero and restores the turn's start score", () => {
    const start = play(x01(["A"], { startScore: 101 }), "T20 S1 |"); // 40 left
    const log = play(start, "S20 T20");
    const s = st(log);
    expect(s.turns[1]!.bust).toBe(true);
    expect(s.turns[1]!.scored).toBe(0);
    expect(s.remaining[0]).toBe(40);
    expect(s.turnClosed).toBe(true);
  });

  it("busts when leaving 1 or finishing on a single with double out", () => {
    expect(st(play(x01(["A"], { startScore: 41 }), "S20 S20")).remaining[0]).toBe(41);
    expect(st(play(x01(["A"], { startScore: 41 }), "S20 S20")).turns[0]!.bust).toBe(true);
    const single = st(play(x01(["A"], { startScore: 20 }), "S20"));
    expect(single.turns[0]!.bust).toBe(true);
    expect(single.finished).toBe(false);
  });

  it("finishes on the double bull", () => {
    expect(st(play(x01(["A"], { startScore: 50 }), "DB")).winner).toBe(0);
  });

  it("supports straight out and master out", () => {
    expect(st(play(x01(["A"], { startScore: 21, outMode: "straight" }), "S20 S1")).winner).toBe(0);
    expect(st(play(x01(["A"], { startScore: 21, outMode: "straight" }), "S20")).remaining[0]).toBe(1);
    expect(st(play(x01(["A"], { startScore: 60, outMode: "master" }), "T20")).winner).toBe(0);
    expect(st(play(x01(["A"], { startScore: 60, outMode: "double" }), "T20")).turns[0]!.bust).toBe(true);
  });

  it("supports double in", () => {
    const s = st(play(x01(["A"], { inMode: "double" }), "T20 D10 S20"));
    expect(s.remaining[0]).toBe(501 - 20 - 20);
    expect(s.turns[0]!.darts.map((d) => d.points)).toEqual([0, 20, 20]);
    expect(st(play(x01(["A"], { inMode: "double" }), "T20")).checkout).toBeNull();
  });

  it("fills unthrown darts with misses on takeout, and undo removes them", () => {
    const log = play(x01(), "T20 |");
    const s = st(log);
    expect(s.turns[0]!.darts.map((d) => [d.segment, d.auto ?? false])).toEqual([
      ["T20", false],
      ["MISS", true],
      ["MISS", true],
    ]);
    expect(s.currentPlayer).toBe(1);
    const back = undo(log);
    expect(back.turns).toEqual([[{ segment: "T20" }]]);
    expect(st(back).currentPlayer).toBe(0);
  });

  it("undoes darts one by one, then reports nothing to undo", () => {
    let log = play(x01(), "S20 S5");
    log = undo(log);
    expect(log.turns).toEqual([[{ segment: "S20" }]]);
    log = undo(log);
    expect(code(() => undo(log))).toBe("nothing-to-undo");
  });

  it("undoing the winning dart reopens the game", () => {
    const log = undo(play(x01(["A"], { startScore: 40 }), "D20"));
    expect(st(log).finished).toBe(false);
    expect(st(log).remaining[0]).toBe(40);
  });

  it("corrects a dart in the current turn", () => {
    const log = correctDart(play(x01(), "S20 S1"), 0, 1, { segment: "T20" });
    expect(st(log).remaining[0]).toBe(501 - 80);
  });

  it("drops darts after a bust created by a correction", () => {
    const start = play(x01(["A"], { startScore: 100 }), "S20 S20 S10");
    const log = correctDart(start, 0, 0, { segment: "T20" }); // 40, then S20 -> 20, S10 -> 10
    expect(st(log).remaining[0]).toBe(10);
    const bust = correctDart(start, 0, 1, { segment: "T20" }); // 80 - 60 = 20 left, then S10 -> 10
    expect(st(bust).remaining[0]).toBe(10);
    const over = correctDart(start, 0, 0, { segment: "DB" }); // 50, S20 -> 30, S10 -> 20
    expect(st(over).remaining[0]).toBe(20);
    const busted = correctDart(play(x01(["A"], { startScore: 30 }), "S10 S10 S5"), 0, 0, { segment: "T20" });
    expect(busted.turns[0]).toEqual([{ segment: "T20" }]);
    expect(st(busted).turns[0]!.bust).toBe(true);
  });

  it("fills a past turn with misses when a correction removes its bust", () => {
    const log = play(x01(["A", "B"], { startScore: 40 }), "S20 T20 | S1 |");
    const fixed = correctDart(log, 0, 1, { segment: "S10" });
    const s = st(fixed);
    expect(s.turns[0]!.darts.map((d) => d.segment)).toEqual(["S20", "S10", "MISS"]);
    expect(s.remaining).toEqual([10, 39]);
  });

  it("ends the game early when a correction creates a win in a past turn", () => {
    const log = play(x01(["A", "B"], { startScore: 40 }), "S20 S10 | S1 | S5 |");
    const fixed = correctDart(log, 0, 1, { segment: "D10" });
    const s = st(fixed);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
    expect(fixed.turns).toEqual([[{ segment: "S20" }, { segment: "D10" }]]);
  });

  it("rejects corrections to darts that do not exist", () => {
    expect(code(() => correctDart(play(x01(), "S1"), 0, 1, { segment: "S2" }))).toBe("no-such-dart");
    expect(code(() => correctDart(play(x01(), "S1"), 3, 0, { segment: "S2" }))).toBe("no-such-dart");
  });

  it("keeps board coordinates and strips unknown fields", () => {
    const log = throwDart(newGame(x01()), { segment: "T20", x: 1, y: -103, auto: true });
    expect(log.turns[0]).toEqual([{ segment: "T20", x: 1, y: -103 }]);
  });

  it("suggests a checkout for the darts left", () => {
    expect(st(play(x01(["A"], { startScore: 170 }), "")).checkout).toEqual(["T20", "T20", "DB"]);
    expect(st(play(x01(["A"], { startScore: 120 }), "S20")).checkout).toEqual(["T20", "D20"]);
    expect(st(play(x01(["A"], { startScore: 120 }), "S20 S20")).checkout).toBeNull();
    expect(st(play(x01(["A"], { startScore: 160 }), "S20")).checkout).toBeNull();
  });

  it("validates the config", () => {
    expect(code(() => newGame(x01([])))).toBe("invalid-config");
    expect(code(() => newGame(x01(["1", "2", "3", "4", "5", "6", "7"])))).toBe("invalid-config");
    expect(code(() => newGame(x01([" "])))).toBe("invalid-config");
    expect(code(() => newGame(x01(["A"], { startScore: 1 })))).toBe("invalid-config");
    expect(newGame(x01(["1", "2", "3", "4", "5", "6"])).turns).toEqual([[]]);
  });
});
