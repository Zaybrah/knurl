import type { Scorer } from "./engine";
import { baseNumber, multiplier, type Segment } from "./segment";
import { CLOCK_TARGETS, type ClockConfig } from "./types";

/** Whether a dart hits a target under the game's rule. The bull has no treble: Trebles takes the double bull. */
export function hitsClockTarget(segment: Segment, target: number, mode: ClockConfig["mode"]): boolean {
  if (baseNumber(segment) !== target) return false;
  const m = multiplier(segment);
  if (mode === "any") return m > 0;
  if (target === 25) return segment === "DB";
  return mode === "doubles" ? m === 2 : m === 3;
}

/**
 * Around the Clock: each player works through 1 to 20, then the bull, one hit per target. The first to
 * hit the bull wins the leg. A dart's `marks` is 1 when it hit its target.
 */
export function clockScorer(config: ClockConfig) {
  const n = config.players.length;
  /** Per player: the index in CLOCK_TARGETS of the target to hit next; CLOCK_TARGETS.length when done. */
  const next = Array<number>(n).fill(0);
  let turnHits = 0;
  const scorer: Scorer = {
    startTurn() {
      turnHits = 0;
    },
    dart(p, d) {
      const target = CLOCK_TARGETS[next[p]!]!;
      const hit = hitsClockTarget(d.segment, target, config.mode);
      if (hit) {
        next[p]!++;
        turnHits++;
      }
      const outcome = next[p] === CLOCK_TARGETS.length ? "win" : "ok";
      return { points: 0, marks: hit ? 1 : 0, outcome };
    },
    endTurn() {
      return turnHits;
    },
  };
  return { scorer, next };
}
