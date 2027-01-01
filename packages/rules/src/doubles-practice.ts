import type { DoubleRecords } from "./doubles";
import type { Scorer } from "./engine";
import { generator } from "./random";
import type { Segment } from "./segment";
import { DARTS_PER_TURN, PRACTICE_ROUNDS, type DoublesDeal, type DoublesRound } from "./types";

/** D1 to D20, then the bull. */
export const DOUBLES: readonly Segment[] = [...Array.from({ length: 20 }, (_, i) => `D${i + 1}` as Segment), "DB"];

/** A double is known from so many darts, and so many have to be known before the weakest mean anything. */
export const KNOWN_DARTS = 10;
export const KNOWN_DOUBLES = 6;
/** These come twice. The rest of the rounds are others, once each. */
const WEAKEST = 3;

/**
 * The weakest of somebody's doubles, or none when too few are known. Each rate is pulled towards their own average, as if
 * there were ten more darts of that: with few darts one bad evening would make a good double the weakest.
 */
export function weakestDoubles(records: DoubleRecords): Segment[] {
  const all = Object.values(records);
  const darts = all.reduce((sum, r) => sum + r.attempts, 0);
  const average = darts > 0 ? all.reduce((sum, r) => sum + r.hits, 0) / darts : 0;
  const known = DOUBLES.flatMap((double) => {
    const r = records[double];
    if (!r || r.attempts < KNOWN_DARTS) return [];
    return [{ double, darts: r.attempts, rate: (r.hits + KNOWN_DARTS * average) / (r.attempts + KNOWN_DARTS) }];
  });
  if (known.length < KNOWN_DOUBLES) return [];
  // The same rate: the one with more darts first, and then the lowest number, which is the order that they have.
  return known
    .sort((a, b) => a.rate - b.rate || b.darts - a.darts)
    .slice(0, WEAKEST)
    .map((k) => k.double);
}

/** The doubles of one player for a game: see DoublesDeal. */
export function dealDoubles(records: DoubleRecords, seed: number): DoublesDeal {
  const random = generator(seed);
  const shuffled = <T>(from: readonly T[]): T[] => {
    const out = [...from];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  const weakest = weakestDoubles(records);
  const others = shuffled(DOUBLES.filter((d) => !weakest.includes(d)));
  const chosen = [...weakest, ...weakest, ...others.slice(0, PRACTICE_ROUNDS - 2 * weakest.length)];
  let doubles = shuffled(chosen);
  while (doubles.some((d, i) => d === doubles[i - 1])) doubles = shuffled(chosen);
  return {
    doubles,
    weakest: weakest.map((double) => ({ double, darts: records[double]!.attempts, hits: records[double]!.hits })),
  };
}

/** Ten rounds of three darts, each at one double. Every hit counts one. Everybody has their own doubles, so nobody wins. */
export function doublesScorer(deals: readonly DoublesDeal[]) {
  const rounds = deals.map((): DoublesRound[] => []);
  const isDone = (p: number) => {
    const last = rounds[p]!.at(-1);
    return rounds[p]!.length === deals[p]!.doubles.length && last !== undefined && last.darts >= DARTS_PER_TURN;
  };
  const scorer: Scorer = {
    startTurn(p) {
      const double = deals[p]!.doubles[rounds[p]!.length];
      if (double) rounds[p]!.push({ double, darts: 0, hits: 0 });
    },
    dart(p, d) {
      const round = rounds[p]!.at(-1)!;
      const hit = d.segment === round.double ? 1 : 0;
      round.darts++;
      round.hits += hit;
      const result = { points: hit, marks: hit };
      if (!deals.every((_, q) => isDone(q))) return { ...result, outcome: "ok" };
      // A game is over when somebody won it, also this one.
      return { ...result, outcome: "win", winner: 0 };
    },
    endTurn: (p) => rounds[p]!.at(-1)?.hits ?? 0,
  };
  return { scorer, rounds };
}
