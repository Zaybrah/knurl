import { describe, expect, it } from "vitest";
import {
  ALL_SEGMENTS,
  CLOCK_TARGETS,
  correctDart,
  dartsLostBy,
  gameState,
  legWindow,
  newGame,
  takeout,
  throwDart,
  type GameConfig,
  type GameLog,
  type GameState,
  type Segment,
} from "./index";
import { cricket, play, x01 } from "./test-helpers";

/** A small seeded generator, so every run plays the same games. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = <T>(from: readonly T[], r: () => number) => from[Math.floor(r() * from.length)]!;

/** Good enough darts to win legs. */
function aim(s: GameState, r: () => number): Segment {
  if (r() < 0.3) return pick(ALL_SEGMENTS, r);
  if (s.kind === "x01") return s.checkout?.[0] ?? "S20";
  if (s.kind === "clock") return `S${Math.min(20, CLOCK_TARGETS[s.next[s.currentPlayer]!] ?? 20)}` as Segment;
  return pick(["T20", "T19", "T18", "T17", "T16", "T15", "DB"], r);
}

function randomGame(config: GameConfig, r: () => number): GameLog {
  let log = newGame(config);
  const steps = 10 + Math.floor(r() * (config.kind === "x01" ? 120 : 400));
  for (let i = 0; i < steps && !gameState(log).finished; i++) {
    const s = gameState(log);
    log = s.turnClosed || r() < 0.1 ? takeout(log) : throwDart(log, { segment: aim(s, r) });
  }
  return log;
}

/** A long game takes longer to replay. */
const GAMES = { x01: 400, cricket: 60, clock: 100 };
const gamesOf = ({ kind }: GameConfig) => GAMES[kind as keyof typeof GAMES];
const thrown = (s: GameState) => s.turns.reduce((n, t) => n + t.darts.filter((d) => !d.auto).length, 0);

const configs: [string, GameConfig][] = [
  ["X01, 2 players", x01(["A", "B"], { startScore: 61, legs: 5 })],
  ["X01, 3 players, double in", x01(["A", "B", "C"], { startScore: 40, inMode: "double", legs: 4 })],
  ["Cricket", { ...cricket(["A", "B"]), legs: 3 }],
  ["Around the Clock", { kind: "clock", players: ["A", "B"], mode: "any", legs: 3 }],
];

describe("a correction in a match", () => {
  it.each(configs)("never moves a dart to another player or another leg: %s", (_name, config) => {
    const r = rng(7);
    let changed = 0;
    for (let n = 0; n < gamesOf(config); n++) {
      const log = randomGame(config, r);
      const before = gameState(log);
      const wins = before.turns.filter((t) => t.win);
      const turn = pick(wins.length > 0 && r() < 0.5 ? wins : before.turns, r);
      if (turn.darts.length === 0) continue;
      const index = Math.floor(r() * turn.darts.length);
      const after = gameState(correctDart(log, turn.turn, index, { segment: pick(ALL_SEGMENTS, r) }));
      for (const t of after.turns) {
        const was = before.turns[t.turn]!;
        expect([t.player, t.leg]).toEqual([was.player, was.leg]);
        if (t.turn === turn.turn) continue;
        const same = t.darts.filter((d) => !d.auto).map((d) => d.segment);
        expect(was.darts.map((d) => d.segment).slice(0, same.length)).toEqual(same);
      }
      if (after.legsWon.join() !== before.legsWon.join()) changed++;
    }
    // Otherwise this says nothing.
    expect(changed).toBeGreaterThan(10);
  });
});

describe("how many darts a correction takes away", () => {
  it.each(configs)("is known beforehand, from the current leg alone: %s", (_name, config) => {
    const r = rng(11);
    let lost = 0;
    let previous = 0;
    for (let n = 0; n < gamesOf(config); n++) {
      const log = randomGame(config, r);
      const s = gameState(log);
      const window = legWindow(log);
      const inLeg = s.turns.slice(window.firstTurn);
      const turn = window.previous && r() < 0.5 ? s.turns[window.previous.turn]! : pick(inLeg, r);
      if (turn.darts.length === 0) continue;
      const index = Math.floor(r() * turn.darts.length);
      const dart = { segment: r() < 0.5 && s.kind === "x01" ? (s.checkout?.[0] ?? "D20") : pick(ALL_SEGMENTS, r) };
      const isFill = turn.darts[index]!.auto ? 1 : 0;
      const real = thrown(s) + isFill - thrown(gameState(correctDart(log, turn.turn, index, dart)));
      const { darts: said, leg } = dartsLostBy(window, turn.turn, index, dart);
      if (turn.turn === window.previous?.turn) previous++;
      // Only in X01 a page can know whether another dart still wins the last leg.
      if (config.kind === "x01" || turn.turn !== window.previous?.turn) expect(said).toBe(real);
      else expect(said).toBeGreaterThanOrEqual(real);
      if (said === 0) continue;
      lost++;
      const now = gameState(correctDart(log, turn.turn, index, dart));
      const wins = (of: GameState) => of.turns.filter((t) => t.win).length;
      if (config.kind !== "x01") continue;
      // The last leg can also be won by an earlier dart of that visit: then the next one just goes on.
      if (leg === "won") expect(now.legWinner !== null || now.turns[turn.turn]!.win).toBe(true);
      else if (leg === "back") expect(wins(now)).toBeLessThan(wins(s));
      else expect(wins(now)).toBe(wins(s));
    }
    expect(lost).toBeGreaterThan(10);
    expect(previous).toBeGreaterThan(10);
  });

  it("counts the darts of the next leg when the last one isn't won any more", () => {
    const window = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | S1 S5"));
    expect(dartsLostBy(window, 0, 0, { segment: "S20" }).darts).toBe(2);
    expect(dartsLostBy(window, 0, 0, { segment: "D20" }).darts).toBe(0);
    expect(dartsLostBy(window, 1, 0, { segment: "S2" }).darts).toBe(0);
  });

  it("doesn't count misses that a Next filled in", () => {
    const window = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "S1 | S1 | S3"));
    expect(dartsLostBy(window, 0, 0, { segment: "D20" }).darts).toBe(2);
  });

  it("never says too few in Cricket, where another dart of the last turn may win the leg", () => {
    const close = "T20 T19 T18 | MISS MISS MISS | T17 T16 T15 | MISS MISS MISS | SB SB SB |";
    const log = play({ ...cricket(["A", "B"]), legs: 2 }, close);
    const window = legWindow(log);
    // DB wins with the second dart, so the third goes.
    expect(gameState(correctDart(log, 4, 1, { segment: "DB" })).turns[4]!.darts).toHaveLength(2);
    expect(dartsLostBy(window, 4, 1, { segment: "DB" }).darts).toBe(1);
    expect(dartsLostBy(window, 4, 1, { segment: "SB" }).darts).toBe(0);
  });

  it("refuses a dart that isn't there", () => {
    const window = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | S1 S5"));
    expect(() => dartsLostBy(window, 0, 1, { segment: "S20" })).toThrow("No dart 2 in turn 1");
    expect(() => dartsLostBy(window, 1, 2, { segment: "S20" })).toThrow("No dart 3 in turn 2");
  });
});
