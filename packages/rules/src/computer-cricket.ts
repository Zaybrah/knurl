import type { Segment } from "./segment";
import { CRICKET_TARGETS, type CricketConfig, type CricketState } from "./types";

type Target = (typeof CRICKET_TARGETS)[number];
/** The most points first. The bull is worth more than all of them, but it is the hardest to hit: it comes last. */
const ORDER: readonly Target[] = [20, 19, 18, 17, 16, 15, 25];
const segmentOf = (target: Target): Segment => (target === 25 ? "DB" : `T${target}`);

/**
 * What the computer aims at in Cricket:
 * 1. Behind on points? Then it scores on the highest number that it has closed and an opponent hasn't.
 * 2. Otherwise it closes its next number, from 20 down to 15, and then the bull.
 *
 * In cut-throat its darts score for the others and the lowest score wins, so there "behind" is having more points than the
 * opponent with the fewest, and it scores on a number that this one still has open.
 */
export function cricketTarget(
  { marks, points }: Pick<CricketState, "marks" | "points">,
  player: number,
  mode: CricketConfig["mode"],
): Segment {
  const others = points.flatMap((_, p) => (p === player ? [] : [p]));
  const isClosed = (p: number, target: Target) => marks[p]![CRICKET_TARGETS.indexOf(target)]! >= 3;
  const theirs = others.map((p) => points[p]!);
  const best = mode === "standard" ? Math.max(...theirs) : Math.min(...theirs);
  const isBehind = mode === "standard" ? points[player]! < best : points[player]! > best;
  const scoredOn = mode === "standard" ? others : others.filter((p) => points[p] === best);
  const scores = ORDER.find((t) => isClosed(player, t) && scoredOn.some((p) => !isClosed(p, t)));
  const closes = ORDER.find((t) => !isClosed(player, t));
  // Behind with everything closed, there is always a number to score on: otherwise an opponent would have won.
  return segmentOf((isBehind ? (scores ?? closes) : closes) ?? 20);
}
