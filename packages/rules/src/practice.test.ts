import { describe, expect, it } from "vitest";
import {
  BOBS27_ROUNDS,
  CLOCK_TARGETS,
  correctDart,
  gameState,
  gameTie,
  newGame,
  playerStats,
  takeout,
  throwDart,
  undo,
  type Bobs27State,
  type ClockState,
  type GameConfig,
  type GameError,
  type GameLog,
} from "./index";
import { play } from "./test-helpers";

const clock = (players = ["A", "B"], mode: "any" | "doubles" | "trebles" = "any", legs = 1): GameConfig => ({
  kind: "clock",
  players,
  mode,
  legs,
});
const bobs = (players = ["A"]): GameConfig => ({ kind: "bobs27", players });
const st = <S>(log: GameLog) => gameState(log) as S;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as GameError).code;
  }
  return "no error";
};

describe("Around the Clock", () => {
  it("moves through 1 to 20 one hit at a time, any segment of the number counting", () => {
    const log = play(clock(), "S1 T2 S20 | S1 S1 S1 | D3 MISS S4");
    const s = st<ClockState>(log);
    expect(s.next).toEqual([4, 1]);
    expect(s.turns[0]!.darts.map((d) => d.marks)).toEqual([1, 1, 0]);
    expect(s.turns[0]!.scored).toBe(2);
  });

  it("only counts doubles in Doubles and trebles in Trebles, and takes the double bull for the bull in both", () => {
    expect(st<ClockState>(play(clock(["A"], "doubles"), "S1 T1 D1 | D2")).next).toEqual([2]);
    expect(st<ClockState>(play(clock(["A"], "trebles"), "D1 T1 S2")).next).toEqual([1]);
  });

  it("is won by the first player to hit the bull after 20", () => {
    let log = newGame(clock(["A", "B"]));
    // A hits every target: seven visits of three, the last one ending on the bull.
    const darts = [...CLOCK_TARGETS.slice(0, 20).map((n) => `S${n}`), "SB"];
    for (let i = 0; i < darts.length; i++) {
      log = throwDart(log, { segment: darts[i] as "S1" });
      if (i % 3 === 2 && i < darts.length - 1) log = takeout(takeout(log)); // B's visit: nothing
    }
    const s = st<ClockState>(log);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
    expect(s.next[0]).toBe(CLOCK_TARGETS.length);
    expect(code(() => throwDart(log, { segment: "S1" }))).toBe("game-finished");
    const [a] = playerStats(s);
    expect(a).toMatchObject({ darts: 21, marks: 21, points: 21, highestTurn: 3 });
  });
});

describe("Bob's 27", () => {
  it("adds each hit on the round's double, and takes the double off a round without a hit", () => {
    // Round 1 (D1): two hits, +4 -> 31. Round 2 (D2): none, -4 -> 27. Round 3 (D3): one, +6 -> 33.
    const log = play(bobs(), "D1 D1 S1 | S2 MISS MISS | D3 T3 S3");
    const s = st<Bobs27State>(log);
    expect(s.scores).toEqual([33]);
    expect(s.rounds).toEqual([3]);
    expect(s.turns.map((t) => t.scored)).toEqual([4, -4, 6]);
    expect(s.turns[0]!.darts.map((d) => [d.points, d.marks])).toEqual([
      [2, 1],
      [2, 1],
      [0, 0],
    ]);
  });

  it("ends when the last round, at the double bull, is played; the score is what remains", () => {
    let log = newGame(bobs());
    for (let r = 0; r < BOBS27_ROUNDS; r++) {
      const target = r < 20 ? `D${r + 1}` : "DB";
      log = throwDart(log, { segment: target as "D1" });
      if (r < BOBS27_ROUNDS - 1) log = takeout(log);
    }
    // One hit per round on D1..D20 (the sum of 2..40 is 420) and one on the bull: 27 + 420 + 50.
    log = throwDart(throwDart(log, { segment: "MISS" }), { segment: "MISS" });
    const s = st<Bobs27State>(log);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(0);
    expect(s.scores).toEqual([497]);
    expect(playerStats(s)[0]).toMatchObject({ darts: 63, marks: 21, points: 497 });
  });

  it("puts a player out at 0 or below and moves past their turns by itself; the highest score wins", () => {
    // A misses D1..D5: 27 - 2 - 4 - 6 - 8 = 7 after four rounds, then -10 -> out in round 5.
    let log = newGame(bobs(["A", "B"]));
    for (let r = 0; r < 5; r++) {
      log = takeout(log); // A: three misses
      log = takeout(throwDart(log, { segment: `D${r + 1}` as "D1" })); // B: one hit
    }
    let s = st<Bobs27State>(log);
    expect(s.out).toEqual([true, false]);
    expect(s.scores[0]).toBe(-3);
    // A's turn is sat out (closed, no darts) and B's has started: nobody taps Next for A.
    expect(s.turns.at(-2)).toMatchObject({ player: 0, closed: true, darts: [] });
    expect(s.currentPlayer).toBe(1);
    expect(s.turnClosed).toBe(false);
    expect(s.rounds).toEqual([5, 5]);
    // B plays on to the end; the game ends after B's last round.
    for (let r = 5; r < BOBS27_ROUNDS; r++) {
      const target = r < 20 ? `D${r + 1}` : "DB";
      log = throwDart(log, { segment: target as "D1" });
      if (r < BOBS27_ROUNDS - 1) log = takeout(log);
    }
    log = takeout(log);
    s = st<Bobs27State>(log);
    expect(s.finished).toBe(true);
    expect(s.winner).toBe(1);
    expect(gameTie(s)).toBeNull();
    expect(playerStats(s)[0]).toMatchObject({ darts: 15, points: -3 });
  });

  it("undo steps back over a turn sat out, to the last dart thrown", () => {
    // A goes out in round 5 (as above); B's round-5 dart is the last thrown.
    let log = play(bobs(["A", "B"]), "| D1 | | D2 | | D3 | | D4 | | D5");
    log = takeout(log); // B's round 5 ends; A sits out; B's round 6 starts
    expect(st<Bobs27State>(log).currentPlayer).toBe(1);
    log = undo(log);
    let s = st<Bobs27State>(log);
    expect(s.currentPlayer).toBe(1);
    expect(s.turns.at(-1)!.darts.map((d) => d.segment)).toEqual(["D5"]);
    log = undo(log);
    s = st<Bobs27State>(log);
    expect(s.turns.at(-1)!.darts).toEqual([]);
    expect(s.scores).toEqual([-3, 47]);
  });

  it("ends at once when everyone is out", () => {
    let log = newGame(bobs(["A"]));
    for (let r = 0; r < 5; r++) log = takeout(log);
    const s = st<Bobs27State>(log);
    expect(s.out).toEqual([true]);
    expect(s.finished).toBe(true);
    expect(s.rounds).toEqual([5]);
  });

  it("a correction that brings a player back leaves the turns they sat out unplayed, not missed", () => {
    // A misses D1 to D5 (out at -3 in round 5, turn 8); B hits one double a round and is in round 7.
    let log = play(bobs(["A", "B"]), "| D1 | | D2 | | D3 | | D4 | | D5 | D6 | D7");
    let s = st<Bobs27State>(log);
    expect(s.out[0]).toBe(true);
    expect(s.turns.filter((t) => t.player === 0 && t.closed && t.darts.length === 0)).toHaveLength(2);
    // A's round-5 first dart was a D5 after all: 7 + 10 = 17, back in.
    log = correctDart(log, 8, 0, { segment: "D5" });
    s = st<Bobs27State>(log);
    expect(s.out).toEqual([false, false]);
    // Rounds 6 and 7 were never thrown: no -12, -14. A is still on 17 and plays round 6 next.
    expect(s.scores[0]).toBe(17);
    expect(s.currentPlayer).toBe(1);
    log = takeout(log);
    s = st<Bobs27State>(log);
    expect(s.rounds).toEqual([5, 7]);
    expect(s.currentPlayer).toBe(0);
    log = throwDart(log, { segment: "D6" });
    expect(st<Bobs27State>(log).scores[0]).toBe(29);
  });

  it("finds a shared top score", () => {
    // A and B hit each double once (497 each); C misses and is out after round 5.
    let log = newGame(bobs(["A", "B", "C"]));
    const visit = (segment: string) => {
      for (const d of [segment, "MISS", "MISS"]) log = throwDart(log, { segment: d as "D1" });
      if (!st<Bobs27State>(log).finished) log = takeout(log);
    };
    for (let r = 0; r < BOBS27_ROUNDS; r++) {
      const target = r < 20 ? `D${r + 1}` : "DB";
      visit(target);
      visit(target);
      if (r < 5) visit("MISS");
    }
    const s = st<Bobs27State>(log);
    expect(s.finished).toBe(true);
    expect(s.scores).toEqual([497, 497, -3]);
    expect(s.winner).toBe(0);
    expect(gameTie(s)).toEqual({ players: [0, 1], score: 497 });
    expect(gameTie(st<Bobs27State>(play(bobs(["A"]), "| | | |")))).toBeNull();
  });

  it("is always a single leg, and a correction that puts a player out drops their later darts", () => {
    expect(code(() => newGame({ kind: "bobs27", players: ["A"], legs: 3 }))).toBe("invalid-config");
    // A misses D1 to D4 (27 -> 25 -> 21 -> 15 -> 7) and hits D5 (17); B hits one double a round.
    let log = play(bobs(["A", "B"]), "| D1 | | D2 | | D3 | | D4 | D5 | D5 |");
    expect(st<Bobs27State>(log).scores[0]).toBe(17);
    // A's round-5 hit (turn 8) was a single: 7 - 10, out. A's next turn (10) is skipped.
    log = correctDart(log, 8, 0, { segment: "S5" });
    const s = st<Bobs27State>(log);
    expect(s.out).toEqual([true, false]);
    expect(s.scores[0]).toBe(-3);
    // A's turn 10 is sat out, so B's turn 11 has started.
    expect(s.turns[10]).toMatchObject({ player: 0, closed: true, darts: [] });
    expect(s.currentPlayer).toBe(1);
    expect(s.turnClosed).toBe(false);
  });
});
