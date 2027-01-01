import { isOneDartFinish } from "./checkout";
import { finishingOf } from "./finishing";
import { gameState } from "./game";
import type { Segment } from "./segment";
import {
  turnDarts,
  type GameConfig,
  type GameLog,
  type GameState,
  type LegWindow,
  type PlayerTotals,
  type TurnSummary,
} from "./types";

export interface HeatPoint {
  x: number;
  y: number;
  segment: Segment;
}

export interface PlayerStats {
  player: number;
  name: string;
  darts: number;
  /** Legs won in the match. */
  legsWon: number;
  /** X01: points scored (busted turns score 0). Cricket: the player's points in the current or last leg. */
  points: number;
  /** X01: points per three darts. */
  threeDartAverage: number;
  /** X01: average over the player's first three turns of each leg. */
  firstNineAverage: number;
  /** X01: best turn score. Cricket: most marks in one turn. */
  highestTurn: number;
  /** X01 turns of 100 or more, and of exactly 180. */
  tons: number;
  maxes: number;
  checkoutAttempts: number;
  checkouts: number;
  /** checkouts / checkoutAttempts, 0..1; null without attempts. */
  checkoutRate: number | null;
  /** Cricket: marks on cricket numbers, including marks beyond closing. */
  marks: number;
  /** Cricket: marks per round (three darts). */
  marksPerRound: number;
  /** Hits per segment, filled-in misses excluded. Only over the turns the state holds (the current leg of a window). */
  segments: Partial<Record<Segment, number>>;
  /** Board positions for a heatmap, where known. Only over the turns the state holds, like segments. */
  heat: HeatPoint[];
}

const round2 = (v: number) => Math.round(v * 100) / 100;

const emptyTotals = (): PlayerTotals => ({
  darts: 0,
  scored: 0,
  first9Darts: 0,
  first9Scored: 0,
  bestTurn: 0,
  bestTurnMarks: 0,
  tons: 0,
  maxes: 0,
  checkoutAttempts: 0,
  checkouts: 0,
  marks: 0,
});

export function addTotals(a: PlayerTotals, b: PlayerTotals): PlayerTotals {
  return {
    darts: a.darts + b.darts,
    scored: a.scored + b.scored,
    first9Darts: a.first9Darts + b.first9Darts,
    first9Scored: a.first9Scored + b.first9Scored,
    bestTurn: Math.max(a.bestTurn, b.bestTurn),
    bestTurnMarks: Math.max(a.bestTurnMarks, b.bestTurnMarks),
    tons: a.tons + b.tons,
    maxes: a.maxes + b.maxes,
    checkoutAttempts: a.checkoutAttempts + b.checkoutAttempts,
    checkouts: a.checkouts + b.checkouts,
    marks: a.marks + b.marks,
  };
}

/** Each player's totals over some turns. Turns of one leg must all be included for first-9 to count right. */
export function playerTotals(config: GameConfig, turns: readonly TurnSummary[]): PlayerTotals[] {
  const totals = config.players.map(emptyTotals);
  const outMode = config.kind === "x01" ? config.outMode : "double";
  const isFinishing = config.kind === "x01" || finishingOf(config) !== null;
  // Turns per player in each leg so far, for the first nine darts.
  const seen = new Map<string, number>();
  for (const t of turns) {
    const p = totals[t.player]!;
    const key = `${t.leg}:${t.player}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const marks = t.darts.reduce((a, d) => a + d.marks, 0);
    const darts = turnDarts(t);
    p.darts += darts;
    p.scored += t.scored;
    if (nth < 3) {
      p.first9Darts += darts;
      p.first9Scored += t.scored;
    }
    p.bestTurn = Math.max(p.bestTurn, t.scored);
    p.bestTurnMarks = Math.max(p.bestTurnMarks, marks);
    if (t.scored >= 100) p.tons++;
    if (t.scored === 180) p.maxes++;
    // Checkout rates only cover visits entered dart by dart: an entered total doesn't say how many darts went at a double.
    if (t.win && !t.entered) p.checkouts++;
    p.marks += marks;
    if (isFinishing) {
      p.checkoutAttempts += t.darts.filter(
        (d) => d.remainingBefore !== undefined && isOneDartFinish(d.remainingBefore, outMode),
      ).length;
    }
  }
  return totals;
}

export function playerStats(state: GameState): PlayerStats[] {
  const { config } = state.log;
  const here = playerTotals(config, state.turns);
  const x01 = config.kind === "x01";
  const isPracticeOfFinishes = finishingOf(config) !== null;
  return config.players.map((name, player) => {
    const earlier = state.earlier?.[player];
    const t = earlier ? addTotals(earlier, here[player]!) : here[player]!;
    // Cricket turn scores in cut-throat are points given to opponents, so use the scoreboard. Bob's 27:
    // the score. Around the Clock: a turn's score is its hits. Practice with finishes: how many were made.
    const points =
      state.kind === "cricket"
        ? state.points[player]!
        : state.kind === "bobs27" || state.kind === "scoring"
          ? state.scores[player]!
          : state.kind === "checkout"
            ? state.made[player]!
            : t.scored;
    // Checkout practice: a checkout is a visit whose dart finished it (marks 1).
    const checkouts = x01 ? t.checkouts : isPracticeOfFinishes ? t.marks : 0;
    const finishing = x01 || isPracticeOfFinishes;
    const segments: Partial<Record<Segment, number>> = {};
    const heat: HeatPoint[] = [];
    for (const turn of state.turns) {
      if (turn.player !== player) continue;
      for (const d of turn.darts) {
        if (d.auto) continue;
        segments[d.segment] = (segments[d.segment] ?? 0) + 1;
        if (d.x !== undefined && d.y !== undefined) heat.push({ x: d.x, y: d.y, segment: d.segment });
      }
    }
    return {
      player,
      name,
      legsWon: state.legsWon[player]!,
      darts: t.darts,
      points,
      threeDartAverage: x01 && t.darts ? round2((points / t.darts) * 3) : 0,
      firstNineAverage: x01 && t.first9Darts ? round2((t.first9Scored / t.first9Darts) * 3) : 0,
      highestTurn: x01 || config.kind === "bobs27" ? t.bestTurn : t.bestTurnMarks,
      tons: x01 ? t.tons : 0,
      maxes: x01 ? t.maxes : 0,
      checkoutAttempts: t.checkoutAttempts,
      checkouts,
      checkoutRate: finishing && t.checkoutAttempts ? round2(checkouts / t.checkoutAttempts) : null,
      marks: x01 ? 0 : t.marks,
      marksPerRound: config.kind === "cricket" && t.darts ? round2((t.marks / t.darts) * 3) : 0,
      segments,
      heat,
    };
  });
}

/** The current leg of a game, with what windowState needs from the turns before it. */
export function legWindow(log: GameLog): LegWindow {
  const s = gameState(log);
  const first = s.legStartTurn;
  const before = s.turns.slice(0, first);
  const legsWon = s.log.config.players.map(() => 0);
  for (const t of before) if (t.legWinner !== null) legsWon[t.legWinner]!++;
  return {
    config: s.log.config,
    firstTurn: first,
    leg: s.leg,
    legsWon,
    turns: s.log.turns.slice(first),
    previous: first > 0 ? before[first - 1]! : null,
    earlier: playerTotals(s.log.config, before),
  };
}
