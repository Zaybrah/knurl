import { bobs27Target } from "./bobs27";
import { finishingOf } from "./finishing";
import type { Segment } from "./segment";
import { CLOCK_TARGETS, type GameState } from "./types";

/** Darts aimed at one double, and how many landed in it. */
export interface DoubleRecord {
  attempts: number;
  hits: number;
}

/** Per double ("D1".."D20", "DB"), the darts aimed at it. */
export type DoubleRecords = Partial<Record<Segment, DoubleRecord>>;

/** The double that takes out this remaining score in one dart under double out, or null. */
function finishingDouble(remaining: number): Segment | null {
  if (remaining === 50) return "DB";
  return remaining >= 2 && remaining <= 40 && remaining % 2 === 0 ? (`D${remaining / 2}` as Segment) : null;
}

/**
 * Darts each player aimed at a double, and whether they hit it. Only where the target is known:
 * - X01 with double out, checkout practice and 121: a dart thrown on a score one double takes out (2 to 40 and
 *   even, or 50);
 * - weakest doubles: every dart, at the double of its round;
 * - Bob's 27: every dart, at its round's double;
 * - Around the Clock in Doubles: every dart, at the double of the number (or the double bull) it was on.
 * Darts filled in by a takeout and visits entered as a total don't count. Over the turns the state holds.
 */
export function doubleAttempts(state: GameState): DoubleRecords[] {
  const config = state.log.config;
  const out: DoubleRecords[] = config.players.map(() => ({}));
  const add = (player: number, target: Segment, segment: Segment) => {
    const r = (out[player]![target] ??= { attempts: 0, hits: 0 });
    r.attempts++;
    if (segment === target) r.hits++;
  };
  if (config.kind === "practice" && config.game === "doubles") {
    const rounds = config.players.map(() => 0);
    for (const t of state.turns) {
      const target = config.deals?.[t.player]?.doubles[rounds[t.player]!++];
      if (target) for (const d of t.darts) if (!d.auto) add(t.player, target, d.segment);
    }
  } else if (config.kind === "x01" || finishingOf(config)) {
    if (config.kind === "x01" && config.outMode !== "double") return out;
    for (const t of state.turns)
      for (const d of t.darts) {
        const target = d.auto || d.remainingBefore === undefined ? null : finishingDouble(d.remainingBefore);
        if (target) add(t.player, target, d.segment);
      }
  } else if (config.kind === "bobs27") {
    // A player's rounds are their turns with darts: a turn sat out (when out) has none.
    const rounds = config.players.map(() => 0);
    for (const t of state.turns) {
      if (t.darts.length === 0) continue;
      const { segment: target } = bobs27Target(rounds[t.player]!++);
      for (const d of t.darts) if (!d.auto) add(t.player, target, d.segment);
    }
  } else if (config.kind === "clock" && config.mode === "doubles") {
    // Targets done per player in the current leg; a new leg starts again at 1.
    const next = config.players.map(() => 0);
    let leg = -1;
    for (const t of state.turns) {
      if (t.leg !== leg) {
        leg = t.leg;
        next.fill(0);
      }
      for (const d of t.darts) {
        const number = CLOCK_TARGETS[next[t.player]!];
        if (number === undefined) break;
        const target = (number === 25 ? "DB" : `D${number}`) as Segment;
        if (d.segment === target) next[t.player]!++;
        if (!d.auto) add(t.player, target, d.segment);
      }
    }
  }
  return out;
}

/** Adds one player's records to a running total. */
export function addDoubles(total: DoubleRecords, more: DoubleRecords): DoubleRecords {
  for (const [segment, r] of Object.entries(more) as [Segment, DoubleRecord][]) {
    const t = (total[segment] ??= { attempts: 0, hits: 0 });
    t.attempts += r.attempts;
    t.hits += r.hits;
  }
  return total;
}
