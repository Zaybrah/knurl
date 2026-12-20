import { isOneDartFinish } from "./checkout";
import type { Segment } from "./segment";
import type { GameState } from "./types";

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
  /** Hits per segment, filled-in misses excluded. */
  segments: Partial<Record<Segment, number>>;
  /** Board positions for a heatmap, where known. */
  heat: HeatPoint[];
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function playerStats(state: GameState): PlayerStats[] {
  const { config } = state.log;
  return config.players.map((name, player) => {
    const turns = state.turns.filter((t) => t.player === player);
    const darts = turns.flatMap((t) => t.darts);
    // Cricket turn scores in cut-throat are points given to opponents, so use the scoreboard.
    const points = state.kind === "x01" ? turns.reduce((a, t) => a + t.scored, 0) : state.points[player]!;
    const first9 = turns.filter((t) => turns.filter((u) => u.leg === t.leg && u.turn < t.turn).length < 3);
    const first9Darts = first9.reduce((a, t) => a + t.darts.length, 0);
    const outMode = config.kind === "x01" ? config.outMode : "double";
    const attempts =
      config.kind === "x01"
        ? darts.filter((d) => d.remainingBefore !== undefined && isOneDartFinish(d.remainingBefore, outMode)).length
        : 0;
    const checkouts = turns.filter((t) => t.win).length;
    const marks = darts.reduce((a, d) => a + d.marks, 0);
    const segments: Partial<Record<Segment, number>> = {};
    const heat: HeatPoint[] = [];
    for (const d of darts) {
      if (d.auto) continue;
      segments[d.segment] = (segments[d.segment] ?? 0) + 1;
      if (d.x !== undefined && d.y !== undefined) heat.push({ x: d.x, y: d.y, segment: d.segment });
    }
    const x01 = config.kind === "x01";
    return {
      player,
      name,
      legsWon: state.legsWon[player]!,
      darts: darts.length,
      points,
      threeDartAverage: x01 && darts.length ? round2((points / darts.length) * 3) : 0,
      firstNineAverage: x01 && first9Darts ? round2((first9.reduce((a, t) => a + t.scored, 0) / first9Darts) * 3) : 0,
      highestTurn: x01
        ? turns.reduce((a, t) => Math.max(a, t.scored), 0)
        : turns.reduce(
            (a, t) =>
              Math.max(
                a,
                t.darts.reduce((m, d) => m + d.marks, 0),
              ),
            0,
          ),
      tons: x01 ? turns.filter((t) => t.scored >= 100).length : 0,
      maxes: x01 ? turns.filter((t) => t.scored === 180).length : 0,
      checkoutAttempts: attempts,
      checkouts: x01 ? checkouts : 0,
      checkoutRate: x01 && attempts ? round2(checkouts / attempts) : null,
      marks: x01 ? 0 : marks,
      marksPerRound: !x01 && darts.length ? round2((marks / darts.length) * 3) : 0,
      segments,
      heat,
    };
  });
}
