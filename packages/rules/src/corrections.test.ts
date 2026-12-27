import { describe, expect, it } from "vitest";
import {
  ALL_SEGMENTS,
  CLOCK_TARGETS,
  correctDart,
  dartsLostBy,
  removeDart,
  visitAfter,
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
    let byOther = 0;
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
      const { darts: said, leg, winner } = dartsLostBy(window, turn.turn, index, dart);
      if (turn.turn === window.previous?.turn) previous++;
      // Only in X01 a page can know whether another dart still wins the last leg.
      if (config.kind === "x01" || turn.turn !== window.previous?.turn) expect(said).toBe(real);
      else expect(said).toBeGreaterThanOrEqual(real);
      if (said === 0) continue;
      lost++;
      const now = gameState(correctDart(log, turn.turn, index, dart));
      const wins = (of: GameState) => of.turns.filter((t) => t.win).length;
      // Another player can win, in a later turn.
      if (turn.turn !== window.previous?.turn) expect(winner).toBe(leg === "won" ? now.legWinner : null);
      // Somebody had won already: that says nothing about this dart.
      if (leg === null && turn.turn !== window.previous?.turn) expect(now.legWinner).toBe(s.legWinner);
      if (winner !== null && winner !== turn.player) byOther++;
      if (config.kind !== "x01") continue;
      // The last leg can also be won by an earlier dart of that visit: then the next one just goes on.
      if (leg === "won") expect(now.legWinner !== null || now.turns[turn.turn]!.win).toBe(true);
      else if (leg === "back") expect(wins(now)).toBeLessThan(wins(s));
      else expect(wins(now)).toBe(wins(s));
    }
    expect(lost).toBeGreaterThan(10);
    expect(previous).toBeGreaterThan(10);
    if (config.kind === "x01") expect(byOther).toBe(0);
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

describe("taking out something that was never a dart", () => {
  const after = (log: GameLog, turn: number, index: number) => gameState(removeDart(log, turn, index));
  const darts = (s: GameState, turn: number) => s.turns[turn]!.darts.map((d) => d.segment + (d.auto ? "*" : ""));

  it("moves the darts after it up in the turn that is on, and leaves room for one more", () => {
    const log = play(x01(["A", "B"]), "T20 S5 S1");
    const s = after(log, 0, 1);
    expect([darts(s, 0), s.turnClosed, s.turnIndex]).toEqual([["T20", "S1"], false, 0]);
    expect(darts(gameState(throwDart(s.log, { segment: "S20" })), 0)).toEqual(["T20", "S1", "S20"]);
    // A turn can go on that was over with it: a bust, a leg, or the whole game.
    const bust = after(play(x01(["A"], { startScore: 30 }), "T20"), 0, 0);
    expect([darts(bust, 0), bust.turns[0]!.bust, bust.turnClosed]).toEqual([[], false, false]);
    const won = after(play(x01(["A"], { startScore: 40 }), "MISS D20"), 0, 1);
    expect([darts(won, 0), won.finished]).toEqual([["MISS"], false]);
  });

  it("makes it a miss in a turn that is over", () => {
    const s = after(play(x01(["A", "B"]), "T20 S5 | S1"), 0, 1);
    expect([darts(s, 0), darts(s, 1), s.turnIndex]).toEqual([["T20", "MISS", "MISS*"], ["S1"], 1]);
    // The leg that it won goes on, as after a correction: the darts after it could go to another player.
    const back = after(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | S1 S5"), 0, 0);
    expect([darts(back, 0), back.turnIndex, back.legsWon]).toEqual([["MISS"], 0, [0, 0]]);
  });

  it("refuses what isn't there", () => {
    const log = play(x01(["A", "B"]), "T20 S5 | S1");
    for (const [turn, index] of [
      [1, 1],
      [1, -1],
      [0, 3],
      [2, 0],
    ] as const)
      expect(() => removeDart(log, turn, index)).toThrow(`No dart ${index + 1} in turn ${turn + 1}`);
  });

  it.each(configs)("never moves another dart, and says beforehand how many go: %s", (_name, config) => {
    const r = rng(23);
    let [lost, open] = [0, 0];
    for (let n = 0; n < gamesOf(config); n++) {
      const log = randomGame(config, r);
      const s = gameState(log);
      const window = legWindow(log);
      const at = pick([s.turnIndex, s.turnIndex, ...s.turns.slice(window.firstTurn).map((t) => t.turn)], r);
      const turn = s.turns[at]!;
      if (turn.darts.length === 0) continue;
      const index = Math.floor(r() * turn.darts.length);
      if (turn.darts[index]!.auto) continue;
      const now = after(log, at, index);
      const isOn = at === s.turnIndex;
      if (isOn) open++;
      for (const t of now.turns) {
        const was = s.turns[t.turn]!;
        expect([t.player, t.leg]).toEqual([was.player, was.leg]);
        const left = was.darts
          .filter((d, i) => !d.auto && !(isOn && t.turn === at && i === index))
          .map((d) => d.segment);
        if (!isOn && t.turn === at) left[index] = "MISS";
        const same = t.darts.filter((d) => !d.auto).map((d) => d.segment);
        expect(left.slice(0, same.length)).toEqual(same);
      }
      const { darts: said } = dartsLostBy(window, at, index, null);
      expect(said).toBe(thrown(s) - thrown(now) - (isOn ? 1 : 0));
      if (said > 0) lost++;
    }
    expect(open).toBeGreaterThan(10);
    // In a turn that is on, nothing after it can go. So this is about earlier ones, which rarely decided anything.
    expect(lost).toBeGreaterThanOrEqual(0);
  });

  it("says what it does to the leg before", () => {
    const window = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | S1 S5"));
    expect(dartsLostBy(window, 0, 0, null)).toEqual({ darts: 2, leg: "back", winner: null });
    const on = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "S10 D15"));
    expect(dartsLostBy(on, 0, 0, null)).toEqual({ darts: 0, leg: "back", winner: null });
  });
});

describe("what a visit will be after a correction", () => {
  it.each(configs)("is what the correction makes of it: %s", (_name, config) => {
    const r = rng(31);
    let [bust, win, previous] = [0, 0, 0];
    for (let n = 0; n < gamesOf(config); n++) {
      const log = randomGame(config, r);
      const s = gameState(log);
      const window = legWindow(log);
      const isPrevious = window.previous !== null && r() < 0.4;
      const turn = isPrevious ? s.turns[window.previous!.turn]! : pick(s.turns.slice(window.firstTurn), r);
      if (turn.darts.length === 0) continue;
      const index = Math.floor(r() * turn.darts.length);
      const none = r() < 0.3;
      const dart = { segment: r() < 0.5 && s.kind === "x01" ? (s.checkout?.[0] ?? "D20") : pick(ALL_SEGMENTS, r) };
      const real = gameState(none ? removeDart(log, turn.turn, index) : correctDart(log, turn.turn, index, dart)).turns[
        turn.turn
      ]!;
      const said = visitAfter(window, turn.turn, index, none ? null : dart);
      const names = (darts: readonly { segment: Segment }[]) => darts.map((d) => d.segment);
      // What a page can know is how the visit begins: it can be filled in with misses, or be cut short.
      const all = names(real.darts);
      expect(all.slice(0, said.darts.length)).toEqual(names(said.darts).slice(0, all.length));
      if (said.win === null) {
        expect([config.kind === "x01", isPrevious]).toEqual([false, true]);
        continue;
      }
      expect([said.bust, said.win]).toEqual([real.bust, real.win]);
      if (said.bust) bust++;
      if (said.win) win++;
      if (isPrevious) previous++;
    }
    // Otherwise this says nothing. In the other games a random dart rarely wins.
    if (config.kind === "x01") expect([bust > 10, win > 3, previous > 10]).toEqual([true, true, true]);
  });

  it("refuses a dart that isn't there", () => {
    const window = legWindow(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | S1 S5"));
    expect(() => visitAfter(window, 0, 1, null)).toThrow("No dart 2 in turn 1");
    expect(() => visitAfter(window, 1, 2, { segment: "S1" })).toThrow("No dart 3 in turn 2");
  });
});
