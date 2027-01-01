import { describe, expect, it } from "vitest";
import {
  ALL_SEGMENTS,
  CLOCK_TARGETS,
  GameError,
  dealDoubles,
  enterVisit,
  gameState,
  legWindow,
  newGame,
  playerStats,
  takeout,
  throwDart,
  turnDarts,
  undo,
  windowState,
  type EnteredVisit,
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

const CRICKET_AIMS: Segment[] = ["T20", "T19", "T18", "T17", "T16", "T15", "DB", "SB", "S20", "MISS"];

/** Mostly sensible darts, so legs end: the suggested checkout in X01, cricket numbers in Cricket. */
function aim(s: GameState, r: () => number): Segment {
  if (s.kind === "x01" && s.checkout && r() < 0.5) return s.checkout[0]!;
  if (s.kind === "checkout" && s.route && r() < 0.7) return s.route[0]!;
  if (s.kind === "clock" && r() < 0.7) {
    const target = CLOCK_TARGETS[s.next[s.currentPlayer]!] ?? 20;
    return target === 25 ? "SB" : (`S${target}` as Segment);
  }
  if (s.kind === "cricket" && r() < 0.8) return CRICKET_AIMS[Math.floor(r() * CRICKET_AIMS.length)]!;
  return ALL_SEGMENTS[Math.floor(r() * ALL_SEGMENTS.length)]!;
}

/** A visit total to try entering: mostly sensible, sometimes impossible (refused, then a dart is thrown). */
function randomVisit(s: GameState, r: () => number): EnteredVisit {
  const roll = r();
  if (s.kind === "x01" && roll < 0.3) return { total: s.remaining[s.currentPlayer]!, darts: 1 + Math.floor(r() * 3) };
  if (roll < 0.4) return { total: 0, darts: 3, bust: true };
  const most = s.kind === "x01" ? Math.min(180, s.remaining[s.currentPlayer]!) : 180;
  return { total: Math.floor(r() * (most + 1)), darts: 3 };
}

let enteredVisits = 0;

/** Plays a game at random: darts, entered visits (X01), takeouts, and undos (also back across leg boundaries). */
function randomGame(config: GameConfig, seed: number, maxSteps = 400): GameLog[] {
  const r = rng(seed);
  let log = newGame(config);
  const out = [log];
  for (let i = 0; i < maxSteps; i++) {
    const s = gameState(log);
    if (s.finished) break;
    const roll = r();
    // Right after a new leg starts, often undo back into the leg that was just won.
    const legJustStarted = s.leg > 0 && s.turnIndex === s.legStartTurn && turnDarts(s.turns.at(-1)!) === 0;
    const canUndo = s.turnIndex > 0 || turnDarts(s.turns[0]!) > 0;
    if (canUndo && (roll < 0.08 || (legJustStarted && roll < 0.5))) log = undo(log);
    else if (s.turnClosed || roll < 0.12) log = takeout(log);
    else if (s.kind === "x01" && turnDarts(s.turns.at(-1)!) === 0 && roll < 0.3) {
      try {
        log = enterVisit(log, randomVisit(s, r));
        enteredVisits++;
      } catch (e) {
        if (!(e instanceof GameError) || e.code !== "invalid-visit") throw e;
        log = throwDart(log, { segment: aim(s, r) });
      }
    } else log = throwDart(log, { segment: aim(s, r) });
    out.push(log);
  }
  return out;
}

/** What a screen reads from a state, apart from the turn list itself. */
function view(s: GameState) {
  const stats = playerStats(s).map(({ segments: _s, heat: _h, ...rest }) => rest);
  const kind =
    s.kind === "x01"
      ? { remaining: s.remaining, opened: s.opened, checkout: s.checkout }
      : s.kind === "cricket"
        ? { marks: s.marks, points: s.points }
        : s.kind === "clock"
          ? { next: s.next }
          : s.kind === "checkout"
            ? {
                ...{ made: s.made, played: s.played, left: s.left, route: s.route },
                ...{ scores: s.scores, rounds: s.rounds, finish: s.finish, turnAt: s.turnAt },
              }
            : s.kind === "doubles"
              ? { scores: s.scores, rounds: s.rounds, deals: s.deals }
              : s.kind === "scoring"
                ? { scores: s.scores, rounds: s.rounds, shanghai: s.shanghai }
                : { scores: s.scores, rounds: s.rounds, out: s.out };
  return {
    turnIndex: s.turnIndex,
    currentPlayer: s.currentPlayer,
    round: s.round,
    legsToWin: s.legsToWin,
    leg: s.leg,
    legsWon: s.legsWon,
    legWinner: s.legWinner,
    legStartTurn: s.legStartTurn,
    turnClosed: s.turnClosed,
    finished: s.finished,
    winner: s.winner,
    previousTurn: s.previousTurn,
    current: s.turns[s.turns.length - 1],
    ...kind,
    stats,
  };
}

const configs: [string, GameConfig][] = [
  ["X01 61, 2 players, first to 3", x01(["A", "B"], { startScore: 61, legs: 3 })],
  [
    "X01 41, 3 players, double in, master out, first to 2",
    x01(["A", "B", "C"], { startScore: 41, inMode: "double", outMode: "master", legs: 2 }),
  ],
  ["X01 21, 1 player, first to 4", x01(["A"], { startScore: 21, legs: 4 })],
  ["Cricket, 2 players, first to 2", { ...cricket(["A", "B"]), legs: 2 }],
  ["Around the Clock, 2 players, first to 2", { kind: "clock", players: ["A", "B"], mode: "any", legs: 2 }],
  ["Bob's 27, 2 players", { kind: "bobs27", players: ["A", "B"] }],
  ["Checkout practice, 2 players", { kind: "checkout", players: ["A", "B"], range: "mid", rounds: 6, seed: 3 }],
  [
    "Checkouts with three turns, 2 players",
    { kind: "practice", game: "checkouts", players: ["A", "B"], range: "all", turns: 3, rounds: 3, seed: 3 },
  ],
  ["121, 2 players", { kind: "practice", game: "121", players: ["A", "B"] }],
  [
    "Weakest doubles, 2 players",
    { kind: "practice", game: "doubles", players: ["A", "B"], deals: [dealDoubles({}, 1), dealDoubles({}, 2)] },
  ],
  ["High score, 2 players", { kind: "practice", game: "high-score", players: ["A", "B"] }],
  ["Halve it, 2 players", { kind: "practice", game: "halve-it", players: ["A", "B"] }],
  ["Shanghai, 2 players", { kind: "practice", game: "shanghai", players: ["A", "B"] }],
  ["Cricket cut-throat, 3 players, first to 2", { ...cricket(["A", "B", "C"], "cutthroat"), legs: 2 }],
];

describe("leg windows", () => {
  it.each(configs)("give the same state as the whole log at every step: %s", (_name, config) => {
    let legs = 0;
    let undoneLegs = 0;
    enteredVisits = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      let prevLeg = 0;
      for (const log of randomGame(config, seed)) {
        const full = gameState(log);
        const s = windowState(legWindow(log));
        expect(view(s)).toEqual(view(full));
        expect(s.turns).toEqual(full.turns.slice(full.legStartTurn));
        expect(s.firstTurn).toBe(full.legStartTurn);
        legs = Math.max(legs, full.leg);
        if (full.leg < prevLeg) undoneLegs++;
        prevLeg = full.leg;
      }
    }
    // The games must reach later legs, and undo back across a leg boundary, for this to mean anything.
    // Most practice games are single legs: nothing to cross.
    if ((config.legs ?? 1) > 1) {
      expect({ legs: legs > 0, undoneLegs: undoneLegs > 0 }).toEqual({ legs: true, undoneLegs: true });
    }
    if (config.kind === "x01") expect(enteredVisits).toBeGreaterThan(5);
  });

  it("hold only the current leg, with the turn before it", () => {
    const log = play(x01(["A", "B"], { startScore: 40, legs: 3 }), "S20 | S1 | D10 | D20 |");
    const w = legWindow(log);
    expect(w.firstTurn).toBe(4);
    expect(w.leg).toBe(2);
    expect(w.legsWon).toEqual([1, 1]);
    expect(w.turns).toEqual([[]]);
    expect(w.previous?.turn).toBe(3);
    expect(w.previous?.win).toBe(true);
    // A: S20 and two filled-in misses, then D10. B: S1 and two misses, then D20.
    expect(w.earlier.map((t) => t.darts)).toEqual([4, 4]);
    expect(w.earlier.map((t) => t.checkouts)).toEqual([1, 1]);
  });
});
