import { describe, expect, it } from "vitest";
import {
  CHECKOUT_RANGES,
  checkoutTargets,
  doubleAttempts,
  gameState,
  gameTie,
  newGame,
  playerStats,
  rematchConfig,
  suggestCheckout,
  takeout,
  throwDart,
  undo,
  type CheckoutConfig,
  type CheckoutState,
  type GameError,
  type GameLog,
} from "./index";

const cfg = (over: Partial<CheckoutConfig> = {}): CheckoutConfig => ({
  kind: "checkout",
  players: ["A"],
  range: "low",
  rounds: 3,
  seed: 7,
  ...over,
});
const st = (log: GameLog) => gameState(log) as CheckoutState;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as GameError).code;
  }
  return "no error";
};
/** Throws darts (segments) and a takeout ("|"). */
const play = (log: GameLog, script: string) =>
  script
    .split(/\s+/)
    .filter(Boolean)
    .reduce((l, t) => (t === "|" ? takeout(l) : throwDart(l, { segment: t as "S1" })), log);
/** The route the engine suggests for a finish, as a script: always a valid checkout. */
const routeOf = (v: number) => suggestCheckout(v, 3, "double")!.join(" ");

describe("checkoutTargets", () => {
  it("deals the same finishes for a seed, in range, finishable in three darts, never twice in a row", () => {
    for (const range of ["low", "mid", "high"] as const) {
      for (const seed of [0, 1, 99, 4294967295]) {
        const t = checkoutTargets(cfg({ range, seed, rounds: 30 }));
        expect(t).toEqual(checkoutTargets(cfg({ range, seed, rounds: 30 })));
        expect(t).toHaveLength(30);
        const { from, to } = CHECKOUT_RANGES[range];
        for (const [i, v] of t.entries()) {
          expect(v).toBeGreaterThanOrEqual(from);
          expect(v).toBeLessThanOrEqual(to);
          expect(suggestCheckout(v, 3, "double")).not.toBeNull();
          if (i > 0) expect(v).not.toBe(t[i - 1]);
        }
      }
    }
    // The bogey numbers never come up.
    const high = new Set(
      Array.from({ length: 50 }, (_, s) => checkoutTargets(cfg({ range: "high", seed: s, rounds: 30 }))).flat(),
    );
    for (const bogey of [159, 162, 163, 165, 166, 168, 169]) expect(high.has(bogey)).toBe(false);
    expect(checkoutTargets(cfg({ seed: 1 }))).not.toEqual(checkoutTargets(cfg({ seed: 2 })));
  });
});

describe("checkout practice", () => {
  it("counts a checkout on a double, ends the visit there, and moves on to the next finish", () => {
    const config = cfg();
    const [first, second] = checkoutTargets(config);
    let log = play(newGame(config), routeOf(first!));
    let s = st(log);
    expect(s.made).toEqual([1]);
    expect(s.turnClosed).toBe(true);
    expect(s.finished).toBe(false);
    // The closed visit shows what it left: nothing.
    expect(s.left).toBe(0);
    expect(s.turns[0]!.darts.at(-1)!.marks).toBe(1);
    expect(s.turns[0]!.scored).toBe(1);
    log = takeout(log);
    s = st(log);
    expect(s.played).toEqual([1]);
    expect(s.left).toBe(second);
    expect(s.route).toEqual(suggestCheckout(second!, 3, "double"));
  });

  it("ends a visit on a bust or after three darts without a checkout, and the finish counts as had", () => {
    const config = cfg({ seed: 1 });
    const targets = checkoutTargets(config);
    let log = play(newGame(config), "MISS MISS MISS |");
    log = throwDart(log, { segment: "MISS" });
    log = undo(log);
    expect(st(log)).toMatchObject({ made: [0], played: [1], left: targets[1] });
    // Every finish here is 60 or less: a T20 goes below 2 (or reaches 0 on a treble): bust.
    log = throwDart(log, { segment: "T20" });
    const s = st(log);
    expect(s.turns.at(-1)).toMatchObject({ bust: true, closed: true });
    expect(s).toMatchObject({ made: [0], played: [2] });
  });

  it("refuses a finish on a single or the outer bull, as double out does", () => {
    // Find a seed whose first finish is 50 or less and even: S(v) or a single that leaves 0 busts.
    let seed = 0;
    while (true) {
      const t = checkoutTargets(cfg({ seed }))[0]!;
      if (t <= 20) break;
      seed++;
    }
    const config = cfg({ seed });
    const t = checkoutTargets(config)[0]!;
    const s = st(throwDart(newGame(config), { segment: `S${t}` as "S1" }));
    expect(s.turns[0]!.bust).toBe(true);
    expect(s.made).toEqual([0]);
    expect(s.played).toEqual([1]);
  });

  it("ends after every player had every finish; most checkouts wins, and a shared top is a tie", () => {
    const config = cfg({ players: ["A", "B"], rounds: 2 });
    const [f1, f2] = checkoutTargets(config);
    // A checks out both; B one.
    let log = play(newGame(config), `${routeOf(f1!)} | ${routeOf(f1!)} | ${routeOf(f2!)} | MISS MISS MISS`);
    let s = st(log);
    expect(s.finished).toBe(true);
    expect(s.made).toEqual([2, 1]);
    expect(s.winner).toBe(0);
    expect(gameTie(s)).toBeNull();
    expect(() => takeout(log)).toThrow();
    // Undo the last dart: the game is open again.
    log = undo(log);
    expect(st(log).finished).toBe(false);
    // Both check out both: a tie on 2.
    log = play(newGame(config), `${routeOf(f1!)} | ${routeOf(f1!)} | ${routeOf(f2!)} | ${routeOf(f2!)}`);
    s = st(log);
    expect(s.finished).toBe(true);
    expect(gameTie(s)).toEqual({ players: [0, 1], score: 2 });
  });

  it("is a single leg, checks rounds and the seed, and a rematch deals new finishes", () => {
    expect(code(() => newGame(cfg({ legs: 2 })))).toBe("invalid-config");
    expect(code(() => newGame(cfg({ rounds: 0 })))).toBe("invalid-config");
    expect(code(() => newGame(cfg({ rounds: 31 })))).toBe("invalid-config");
    expect(code(() => newGame(cfg({ seed: -1 })))).toBe("invalid-config");
    expect(code(() => newGame(cfg({ seed: 1.5 })))).toBe("invalid-config");
    const config = cfg({ players: ["A", "B"] });
    const again = rematchConfig(config) as CheckoutConfig;
    expect(again.players).toEqual(["B", "A"]);
    expect(again.seed).not.toBe(config.seed);
    expect(checkoutTargets(again)).not.toEqual(checkoutTargets(config));
    expect(rematchConfig(config)).toEqual(again);
  });

  it("counts checkouts, darts at a one-dart finish, and doubles for stats", () => {
    const config = cfg({ rounds: 2 });
    const [f1, f2] = checkoutTargets(config);
    const log = play(newGame(config), `${routeOf(f1!)} | MISS MISS MISS`);
    const s = st(log);
    const [a] = playerStats(s);
    expect(a).toMatchObject({ points: 1, checkouts: 1, marks: 1 });
    expect(a!.checkoutAttempts).toBeGreaterThanOrEqual(1);
    // The last dart of the route was thrown at its double.
    const last = suggestCheckout(f1!, 3, "double")!.at(-1)!;
    expect(doubleAttempts(s)[0]![last]).toMatchObject({ hits: 1 });
    expect(f2).toBeGreaterThan(0);
  });

  it("marks a bust on the last visit as a bust, as well as the end of the game", () => {
    // One finish (the seed deals 2); T20 busts it and ends the game.
    const config = cfg({ rounds: 1, seed: 7 });
    expect(checkoutTargets(config)).toEqual([2]);
    const s = st(throwDart(newGame(config), { segment: "T20" }));
    expect(s.finished).toBe(true);
    expect(s.turns[0]).toMatchObject({ bust: true, win: true, closed: true });
    expect(s.made).toEqual([0]);
  });

  it("refuses an unknown range", () => {
    expect(code(() => newGame(cfg({ range: "huge" as "low" })))).toBe("invalid-config");
  });
});
