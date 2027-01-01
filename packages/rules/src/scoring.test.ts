import { describe, expect, it } from "vitest";
import {
  HALVE_IT,
  correctDart,
  dartsLostBy,
  gameState,
  gameTie,
  hasWinner,
  legWindow,
  newGame,
  playerStats,
  rematchConfig,
  roundTarget,
  takeout,
  undo,
  type GameConfig,
  type GameLog,
  type ScoringConfig,
  type ScoringState,
} from "./index";
import { play } from "./test-helpers";

const of = (game: ScoringConfig["game"], ...players: string[]): ScoringConfig => ({ kind: "practice", game, players });
const st = (log: GameLog) => gameState(log) as ScoringState;
const turns = (n: number, script: string) => Array.from({ length: n }, () => script).join(" | ");

describe("high score", () => {
  it("counts every point of ten turns, and the most wins", () => {
    let log = play(of("high-score", "A", "B"), "T20 S5 MISS | S20 DB SB");
    expect(st(log)).toMatchObject({ total: 10, scores: [65, 95], finished: false });
    expect(gameState(log).turns.map((t) => t.scored)).toEqual([65, 95]);
    log = play(log, `| ${turns(18, "S1 S1 S1")}`);
    expect(st(log)).toMatchObject({ finished: true, winner: 1, scores: [92, 122] });
    expect(playerStats(gameState(log)).map((s) => s.points)).toEqual([92, 122]);
    expect(st(undo(log))).toMatchObject({ finished: false, scores: [92, 121] });
  });

  it("is won by the most points, whoever threw last, and a turn without any takes nothing away", () => {
    const log = play(of("high-score", "A", "B"), `S20 MISS MISS | ${turns(19, "MISS MISS MISS")}`);
    expect(st(log)).toMatchObject({ finished: true, winner: 0, scores: [20, 0] });
  });

  it("is a tie on the same score", () => {
    const log = play(of("high-score", "A", "B"), turns(20, "S1 S1 S1"));
    expect(gameTie(gameState(log))).toEqual({ players: [0, 1], score: 30 });
    expect(hasWinner(log.config)).toBe(true);
  });
});

describe("halve it", () => {
  it("is at 15, 16, any double, 17, 18, any treble, 19, 20 and the bull", () => {
    expect(HALVE_IT.map((_, i) => roundTarget("halve-it", i))).toEqual([
      ...[15, 16, "double", 17, 18, "treble", 19, 20, 25],
    ]);
    // What counts in each round, with two darts that don't.
    const hits = ["T15", "D16", "DB", "S17", "T18", "T1", "D19", "S20", "SB"];
    const wrong = ["S16", "S15", "T20", "S18", "S17", "D20", "S20", "S19", "S20"];
    let log = newGame(of("halve-it", "A"));
    const scores: number[] = [];
    hits.forEach((hit, i) => {
      log = play(log, `${wrong[i]} ${hit} MISS`);
      scores.push(st(log).scores[0]!);
      if (i < hits.length - 1) log = takeout(log);
    });
    // From 40: 45, 32, 50, 17, 54, 3, 38, 20 and 25 points.
    expect(scores).toEqual([85, 117, 167, 184, 238, 241, 279, 299, 324]);
    expect(st(log)).toMatchObject({ finished: true, winner: 0 });
    expect(playerStats(gameState(log))[0]).toMatchObject({ marks: 9, darts: 27, points: 324 });
  });

  it("halves the score when nothing was hit, but only after the third dart, and rounds half a point up", () => {
    let log = play(of("halve-it", "A"), "S15 MISS MISS | MISS S20");
    expect(st(log)).toMatchObject({ scores: [55] });
    expect(st(log).rounds[0]![1]).toMatchObject({ before: 55, darts: 2, halved: false });
    log = play(log, "MISS");
    expect(st(log)).toMatchObject({ scores: [28] });
    expect(st(log).rounds[0]![1]).toMatchObject({ before: 55, darts: 3, halved: true });
    expect(st(undo(log)).scores).toEqual([55]);
    // The same when the darts are taken out before that: the others were misses.
    expect(st(play(of("halve-it", "A"), "S15 MISS MISS | MISS | ")).scores).toEqual([28]);
  });

  it("a correction changes what comes after it, and takes nothing away", () => {
    const log = play(of("halve-it", "A"), "MISS MISS MISS | S16 MISS MISS | D2");
    expect(st(log).scores).toEqual([40]);
    expect(dartsLostBy(legWindow(log), 0, 0, { segment: "T15" }).darts).toBe(0);
    expect(st(correctDart(log, 0, 0, { segment: "T15" }))).toMatchObject({ scores: [105], turnIndex: 2 });
  });
});

describe("Shanghai", () => {
  it("counts only the number of the round: once, twice or three times", () => {
    const log = play(of("shanghai", "A", "B"), "S1 T1 S20 | D1 D1 D1 | S2 T1 MISS");
    expect(st(log)).toMatchObject({ total: 7, scores: [6, 6], shanghai: null });
    expect(st(log).rounds[0]!.map((r) => r.rings)).toEqual([[1, 3], [1]]);
  });

  it("is won at once with a single, a double and a treble in one turn, in any order, whatever the scores are", () => {
    const config = of("shanghai", "A", "B", "C");
    const before = "T1 T1 T1 | MISS MISS MISS | T1 T1 T1 | T2 T2 T2";
    for (const won of ["S2 D2 T2", "T2 D2 S2", "D2 T2 S2"]) {
      const log = play(config, `${before} | ${won}`);
      expect(st(log)).toMatchObject({ finished: true, winner: 1, shanghai: 1, scores: [27, 12, 9] });
      expect(gameTie(gameState(log))).toBeNull();
      // C doesn't throw in this round any more.
      expect(st(log).rounds.map((r) => r.length)).toEqual([2, 2, 1]);
      expect(() => takeout(log)).toThrow();
    }
    // Also with the same score as somebody else: it is no tie.
    const even = play(of("shanghai", "A", "B"), "T1 T1 MISS | S1 D1 T1");
    expect(st(even)).toMatchObject({ winner: 1, scores: [6, 6] });
    expect(gameTie(gameState(even))).toBeNull();
    // Only in this game.
    for (const game of ["high-score", "halve-it"] as const)
      expect(st(play(of(game, "A"), "S15 D15 T15"))).toMatchObject({ finished: false, shanghai: null });
    // Not over two turns, and not with another number.
    expect(st(play(of("shanghai", "A"), "S1 D1 MISS | T2 S2 S2")).finished).toBe(false);
    expect(st(play(of("shanghai", "A"), "S1 D1 T2")).finished).toBe(false);
  });

  it("goes on when a correction says that it was none, and ends when one says that it was", () => {
    const config = of("shanghai", "A", "B");
    const won = play(config, "S1 D1 T1");
    expect(dartsLostBy(legWindow(won), 0, 2, { segment: "S1" })).toMatchObject({ darts: 0 });
    const goesOn = correctDart(won, 0, 2, { segment: "S1" });
    expect(st(goesOn)).toMatchObject({ finished: false, shanghai: null, turnClosed: true });
    expect(st(play(goesOn, "| S1"))).toMatchObject({ currentPlayer: 1, scores: [4, 1] });
    expect(st(undo(won))).toMatchObject({ finished: false, scores: [3, 0] });
    // The darts of B were thrown after the game was over.
    const went = play(config, "S1 D1 MISS | S1 S1");
    expect(dartsLostBy(legWindow(went), 0, 2, { segment: "T1" })).toEqual({ darts: 2, leg: "won", winner: 0 });
    expect(st(correctDart(went, 0, 2, { segment: "T1" }))).toMatchObject({ finished: true, winner: 0, shanghai: 0 });
  });

  it("without one the most points after seven rounds win, and the same is a tie", () => {
    const all = Array.from({ length: 7 }, (_, i) => `S${i + 1} MISS MISS`);
    const tie = play(of("shanghai", "A", "B"), all.map((t) => `${t} | ${t}`).join(" | "));
    expect(gameTie(gameState(tie))).toEqual({ players: [0, 1], score: 28 });
    const won = correctDart(tie, 13, 0, { segment: "T7" });
    expect(st(won)).toMatchObject({ finished: true, winner: 1, scores: [28, 42] });
    expect(gameTie(gameState(won))).toBeNull();
  });
});

it("is one leg, and in a rematch the next player starts", () => {
  for (const game of ["high-score", "halve-it", "shanghai"] as const) {
    expect(() => newGame({ ...of(game, "A"), legs: 2 })).toThrow("single leg");
    expect(rematchConfig(of(game, "A", "B"))).toEqual(of(game, "B", "A"));
  }
  expect(() => newGame({ kind: "practice", game: "toString", players: ["A"] } as unknown as GameConfig)).toThrow(
    "no such practice game",
  );
});
