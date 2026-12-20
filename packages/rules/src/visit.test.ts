import { describe, expect, it } from "vitest";
import {
  correctDart,
  enterVisit,
  gameState,
  newGame,
  playerStats,
  takeout,
  undo,
  visitProblem,
  type EnteredVisit,
  type GameError,
  type GameLog,
  type X01Config,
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
const at = (remaining: number, over: Partial<X01Config> = {}, opened = true) => ({
  remaining,
  opened,
  config: { inMode: "straight" as const, outMode: "double" as const, ...over },
});
const v = (total: number, darts = 3): EnteredVisit => ({ total, darts });
const bust: EnteredVisit = { total: 0, darts: 3, bust: true };

describe("visit totals: what can be entered", () => {
  it("accepts any total three darts can score, and refuses the rest", () => {
    for (const ok of [0, 1, 26, 60, 100, 140, 171, 174, 177, 180]) expect(visitProblem(at(501), v(ok))).toBeNull();
    for (const no of [163, 166, 169, 172, 173, 175, 176, 178, 179]) {
      expect(visitProblem(at(501), v(no))).toBe(`No three darts score ${no}`);
    }
    expect(visitProblem(at(501), v(181))).toBe("A visit scores 0 to 180");
    expect(visitProblem(at(501), v(-1))).toBe("A visit scores 0 to 180");
    expect(visitProblem(at(501), v(60.5))).toBe("A visit scores 0 to 180");
  });

  it("needs three darts unless the visit checks out", () => {
    expect(visitProblem(at(501), v(60, 2))).toBe("A visit that doesn't finish has 3 darts");
    expect(visitProblem(at(501), v(60, 4))).toBe("A visit has 1 to 3 darts");
  });

  it("checks checkouts against the darts and the out rule", () => {
    expect(visitProblem(at(170), v(170, 3))).toBeNull();
    expect(visitProblem(at(170), v(170, 2))).toBe("170 can't be checked out with 2 darts");
    expect(visitProblem(at(100), v(100, 2))).toBeNull(); // T20 D20
    expect(visitProblem(at(100), v(100, 1))).toBe("100 can't be checked out with 1 dart");
    expect(visitProblem(at(40), v(40, 1))).toBeNull();
    expect(visitProblem(at(50), v(50, 1))).toBeNull(); // bull
    expect(visitProblem(at(41), v(41, 1))).toBe("41 can't be checked out with 1 dart");
    // Bogey numbers: no three darts finish them on a double.
    for (const bogey of [159, 162, 163, 165, 166, 168, 169]) {
      expect(visitProblem(at(bogey), v(bogey))).toBe(`${bogey} can't be checked out in one visit`);
    }
    // Master out finishes on trebles too; straight out on anything.
    expect(visitProblem(at(57, { outMode: "master" }), v(57, 1))).toBeNull();
    expect(visitProblem(at(57), v(57, 1))).toBe("57 can't be checked out with 1 dart");
    expect(visitProblem(at(3, { outMode: "straight" }), v(3, 1))).toBeNull();
    expect(visitProblem(at(179, { outMode: "straight" }), v(179))).toBe("179 can't be checked out in one visit");
  });

  it("refuses totals that would bust, and bust where none is possible", () => {
    expect(visitProblem(at(50), v(60))).toBe("60 from 50 is a bust. Enter Bust instead");
    expect(visitProblem(at(50), v(49))).toBe("49 from 50 is a bust. Enter Bust instead");
    expect(visitProblem(at(50, { outMode: "straight" }), v(49))).toBeNull();
    expect(visitProblem(at(100), bust)).toBeNull();
    expect(visitProblem(at(181), bust)).toBeNull(); // 180 leaves 1
    expect(visitProblem(at(182), bust)).toBe("You can't bust from 182");
    expect(visitProblem(at(501), bust)).toBe("You can't bust from 501");
    expect(visitProblem(at(100), { total: 20, darts: 3, bust: true })).toBe("A bust scores nothing");
    // The darts of a bust: the last one busts.
    expect(visitProblem(at(100), { total: 0, darts: 1, bust: true })).toBe("You can't bust from 100 with 1 dart");
    expect(visitProblem(at(100), { total: 0, darts: 2, bust: true })).toBeNull(); // T20 T20
    expect(visitProblem(at(62), { total: 0, darts: 1, bust: true })).toBe("You can't bust from 62 with 1 dart");
    expect(visitProblem(at(60), { total: 0, darts: 1, bust: true })).toBeNull(); // T20 finishes on a treble
    expect(visitProblem(at(50), { total: 0, darts: 1, bust: true })).toBeNull(); // T17
    expect(visitProblem(at(2), { total: 0, darts: 1, bust: true })).toBeNull(); // S1 leaves 1
  });

  it("knows double in starts scoring with a double", () => {
    const closed = (remaining: number) => at(remaining, { inMode: "double" }, false);
    expect(visitProblem(closed(501), v(180))).toBe("180 isn't possible: double in starts with a double");
    expect(visitProblem(closed(501), v(170))).toBeNull(); // DB T20 T20
    expect(visitProblem(closed(501), v(1))).toBe("1 isn't possible: double in starts with a double");
    expect(visitProblem(closed(501), v(3))).toBeNull(); // D1 S1
    expect(visitProblem(closed(40), v(40, 1))).toBeNull(); // D20 opens and finishes
  });
});

describe("visit totals in a game", () => {
  it("score the visit and close the turn, and a takeout moves on", () => {
    let log = enterVisit(newGame(x01()), v(100));
    let s = st(log);
    expect(s.remaining).toEqual([401, 501]);
    expect(s.turnClosed).toBe(true);
    expect(s.turns[0]).toMatchObject({ darts: [], entered: { total: 100, darts: 3 }, scored: 100, bust: false });
    log = takeout(log);
    s = st(log);
    expect(s.currentPlayer).toBe(1);
    expect(code(() => takeout(enterVisit(log, v(60))))).toBe("no error");
  });

  it("record a bust as nothing scored", () => {
    let log = play(x01(["A"], { startScore: 60 }), "S20 S20 S10 |");
    log = enterVisit(log, bust);
    expect(st(log).remaining).toEqual([10]);
    expect(st(log).turns[1]).toMatchObject({ entered: { total: 0, darts: 3, bust: true }, scored: 0, bust: true });
  });

  it("win a leg with a checkout", () => {
    const log = enterVisit(play(x01(["A", "B"], { startScore: 101 }), "T20 S1 MISS | S1 |"), v(40, 2));
    const s = st(log);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
  });

  it("refuse impossible totals and totals in a turn that has darts", () => {
    const log = newGame(x01());
    expect(code(() => enterVisit(log, v(179)))).toBe("invalid-visit");
    expect(code(() => enterVisit(play(log, "T20"), v(60)))).toBe("invalid-visit");
    expect(code(() => enterVisit(enterVisit(log, v(60)), v(60)))).toBe("turn-closed");
    expect(code(() => enterVisit(newGame(cricket()), v(60)))).toBe("invalid-visit");
    // A bust is entered as Bust, never as a total.
    expect(code(() => enterVisit(play(x01(["A"], { startScore: 50 }), ""), v(60)))).toBe("invalid-visit");
  });

  it("are removed by one undo, and an undone takeout goes back to them", () => {
    let log = takeout(enterVisit(newGame(x01()), v(81)));
    log = undo(log);
    expect(st(log).turns.at(-1)?.entered).toEqual({ total: 81, darts: 3 });
    log = undo(log);
    expect(st(log).remaining).toEqual([501, 501]);
    expect(log.turns).toEqual([[]]);
    expect(code(() => undo(log))).toBe("nothing-to-undo");
  });

  it("turn into a bust when a correction earlier leaves a score they no longer check out", () => {
    // 100: S20 S20 S20 leaves 40, then 40 entered as a one-dart checkout.
    let log = enterVisit(play(x01(["A"], { startScore: 100 }), "S20 S20 S20 |"), v(40, 1));
    expect(st(log).finished).toBe(true);
    log = correctDart(log, 0, 0, { segment: "S19" });
    const s = st(log);
    expect(s.finished).toBe(false);
    expect(s.remaining).toEqual([41]);
    expect(s.turns[1]).toMatchObject({ bust: true, scored: 0 });
    // Darts can't be corrected inside an entered visit.
    expect(code(() => correctDart(log, 1, 0, { segment: "D20" }))).toBe("no-such-dart");
  });

  it("turn into a bust when a correction leaves a double-in player not open for a total that needs a double", () => {
    // Ann opens with D20, then enters 180; her D20 is corrected to S20, so she was never open.
    const config = x01(["Ann"], { inMode: "double" });
    let log = takeout(enterVisit(takeout(play(config, "D20 MISS MISS")), v(180)));
    expect(st(log).remaining).toEqual([281]);
    log = correctDart(log, 0, 0, { segment: "S20" });
    const s = st(log);
    expect(s.turns[1]).toMatchObject({ bust: true, scored: 0 });
    expect(s.remaining).toEqual([501]);
    // A total that can start with a double still counts: 170 is DB T20 T20.
    let ok = takeout(enterVisit(takeout(play(config, "D20 MISS MISS")), v(170)));
    ok = correctDart(ok, 0, 0, { segment: "S20" });
    expect(st(ok).remaining).toEqual([331]);
  });

  it("count toward darts and averages but not segments, the heatmap or checkout rates", () => {
    let log = takeout(enterVisit(newGame(x01(["A"], { startScore: 201 })), v(180)));
    log = enterVisit(log, v(21, 2)); // 21 = S1 D10
    const [a] = playerStats(gameState(log));
    expect(a).toMatchObject({
      darts: 5,
      points: 201,
      threeDartAverage: 120.6,
      firstNineAverage: 120.6,
      highestTurn: 180,
      tons: 1,
      maxes: 1,
      checkoutAttempts: 0,
      checkouts: 0,
      checkoutRate: null,
      segments: {},
      heat: [],
    });
  });
});
