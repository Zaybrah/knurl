import type { Scorer } from "./engine";
import { baseNumber, multiplier, segmentValue, type Segment } from "./segment";
import { DARTS_PER_TURN, PRACTICE_ROUNDS, type ScoringConfig, type ScoringRound } from "./types";

type Game = ScoringConfig["game"];
/** What a round is at: a number (25 for the bull), any double or any treble. */
export type RoundTarget = number | "double" | "treble";

/** The rounds of halve it, and what everybody starts with, so that the first one counts too. */
export const HALVE_IT: readonly RoundTarget[] = [15, 16, "double", 17, 18, "treble", 19, 20, 25];
export const HALVE_IT_START = 40;
/** In Shanghai round 1 is at the 1, round 2 at the 2, and so on. */
export const SHANGHAI_ROUNDS = 7;

const ROUNDS: Record<Game, number> = {
  "high-score": PRACTICE_ROUNDS,
  "halve-it": HALVE_IT.length,
  shanghai: SHANGHAI_ROUNDS,
};

/** What a round (from 0) is at. Null in high score, where every dart counts. */
export function roundTarget(game: Game, round: number): RoundTarget | null {
  if (game === "high-score") return null;
  return game === "shanghai" ? round + 1 : HALVE_IT[round]!;
}

function scores(target: RoundTarget | null, segment: Segment): boolean {
  if (segment === "MISS") return false;
  if (target === null) return true;
  if (target === "double") return multiplier(segment) === 2;
  if (target === "treble") return multiplier(segment) === 3;
  return baseNumber(segment) === target;
}

/** A single, a double and a treble, in any order. */
const isShanghai = (rings: readonly number[]) => [1, 2, 3].every((ring) => rings.includes(ring));

/**
 * High score, halve it and Shanghai: a number of rounds of three darts, in which every dart that is in what the round is at
 * scores its points. In halve it a round without any halves the score, with half a point rounded up, once its third dart is
 * thrown. In Shanghai a single, a double and a treble in one turn win at once, whatever the scores are. Otherwise the most
 * points win; on a tie `winner` is the first of them, and gameTie says who shares it. A dart's `marks` is 1 when it hit what
 * the round is at.
 */
export function scoringScorer(players: number, game: Game) {
  const total = ROUNDS[game];
  const rounds = Array.from({ length: players }, (): ScoringRound[] => []);
  const totals = Array<number>(players).fill(game === "halve-it" ? HALVE_IT_START : 0);
  const shanghai: { by: number | null } = { by: null };
  const isDone = (all: readonly ScoringRound[]) => all.length === total && all.at(-1)!.darts >= DARTS_PER_TURN;
  const scorer: Scorer = {
    startTurn(p) {
      rounds[p]!.push({ before: totals[p]!, darts: 0, points: 0, rings: [], halved: false });
    },
    dart(p, d) {
      const round = rounds[p]!.at(-1)!;
      const target = roundTarget(game, rounds[p]!.length - 1);
      const isHit = scores(target, d.segment);
      const points = isHit ? segmentValue(d.segment) : 0;
      round.darts++;
      round.points += points;
      if (isHit) round.rings.push(multiplier(d.segment));
      round.halved = game === "halve-it" && round.darts === DARTS_PER_TURN && round.points === 0;
      totals[p] = round.halved ? Math.ceil(round.before / 2) : round.before + round.points;
      const result = { points, marks: isHit && target !== null ? 1 : 0 };
      if (game === "shanghai" && isShanghai(round.rings)) {
        shanghai.by = p;
        return { ...result, outcome: "win", winner: p };
      }
      if (!rounds.every(isDone)) return { ...result, outcome: "ok" };
      return { ...result, outcome: "win", winner: totals.indexOf(Math.max(...totals)) };
    },
    endTurn: (p) => rounds[p]!.at(-1)!.points,
  };
  return { scorer, total, rounds, scores: totals, shanghai };
}
