import { isValidFinish, suggestCheckout } from "./checkout";
import { checkoutTargets } from "./checkout-practice";
import type { DartResult, Scorer } from "./engine";
import { segmentValue, type Segment } from "./segment";
import { DARTS_PER_TURN, PRACTICE_ROUNDS, type FinishRound, type GameConfig } from "./types";

/** In 121: the first number, and how many turns there are for each. */
export const FIRST_121 = 121;
export const TURNS_121 = 3;

/** A practice game of finishes: how many numbers each player gets, in how many turns each, and which comes next. */
export interface Finishing {
  game: "checkouts" | "121";
  total: number;
  turns: number;
  /** The next number of a player who had these. */
  next: (rounds: readonly FinishRound[]) => number;
  /** What counts at the end, for who was best. */
  score: (rounds: readonly FinishRound[]) => number;
}

const madeIn = (rounds: readonly FinishRound[]) => rounds.filter((r) => r.madeIn !== null);

/** The highest number that somebody finished, or null. */
export const highestFinish = (rounds: readonly FinishRound[]): number | null =>
  madeIn(rounds).reduce<number | null>((most, r) => Math.max(most ?? 0, r.finish), null);

/** Null for a game that isn't about finishes. X01 isn't practice. */
export function finishingOf(config: GameConfig): Finishing | null {
  if (config.kind === "checkout" || (config.kind === "practice" && config.game === "checkouts")) {
    const targets = checkoutTargets(config);
    const turns = config.kind === "checkout" ? 1 : config.turns;
    return {
      game: "checkouts",
      total: targets.length,
      turns,
      next: (rounds) => targets[rounds.length]!,
      score: (rounds) => madeIn(rounds).length,
    };
  }
  if (config.kind !== "practice" || config.game !== "121") return null;
  return {
    game: "121",
    total: PRACTICE_ROUNDS,
    turns: TURNS_121,
    // With ten numbers this stays between 111 and 131, and three darts can finish all of those.
    next: (rounds) => {
      const last = rounds.at(-1);
      return last ? last.finish + (last.madeIn === null ? -1 : 1) : FIRST_121;
    },
    score: (rounds) => highestFinish(rounds) ?? 0,
  };
}

/**
 * Practice with finishes, under double out. Players take turns as in X01, each with a number of their own: after so many
 * turns without finishing it, or once it is finished, their next turn is at the next number. A bust puts back what was left
 * at the start of that turn. A turn ends at the finish, a bust or the third dart. Who has had all numbers is skipped, and
 * the game ends when everybody has. On a tie `winner` is the first of them, and gameTie says who shares it. A dart's
 * `marks` is 1 when it finished the number.
 */
export function finishingScorer(players: number, { total, turns, next, score }: Finishing) {
  const all = <T>(value: () => T) => Array.from({ length: players }, value);
  const rounds = all<FinishRound[]>(() => []);
  /** The number that each is at, or null when they have had all. Until the next turn begins, one that is over stays. */
  const finish = all<number | null>(() => next([]));
  const left = all(() => next([]));
  /** Which turn at that number it is, or was for who isn't up: from 1. */
  const turn = all(() => 1);
  /** Theirs is over: the next turn of anybody brings their next number. */
  const over = all(() => false);
  /** They had a turn at it, so their next one is another. */
  const hadTurn = all(() => false);
  let darts = 0;
  let atStart = 0;
  let finished = false;

  const isDone = (p: number) => rounds[p]!.length >= total;
  const goOn = (p: number) => {
    if (!over[p]) return;
    over[p] = hadTurn[p] = false;
    turn[p] = 1;
    finish[p] = isDone(p) ? null : next(rounds[p]!);
    left[p] = finish[p] ?? 0;
  };
  const end = (p: number, result: Omit<DartResult, "outcome">, bust: boolean): DartResult => {
    hadTurn[p] = true;
    if (bust) left[p] = atStart;
    if (finished || turn[p]! >= turns) {
      rounds[p]!.push({ finish: finish[p]!, madeIn: finished ? turn[p]! : null });
      over[p] = true;
      if (rounds.every((_, q) => isDone(q))) {
        const scores = rounds.map(score);
        return { ...result, outcome: "win", winner: scores.indexOf(Math.max(...scores)), ...(bust && { bust }) };
      }
    }
    return { ...result, outcome: bust ? "bust" : "done" };
  };
  const scorer: Scorer = {
    skips: isDone,
    // With one turn for each number everybody is done in the same round.
    emptyPastTurnsSatOut: turns > 1,
    goal: (p) => (isDone(p) ? "done" : `${rounds[p]!.length} ${finish[p]}`),
    startTurn(p) {
      for (let q = 0; q < players; q++) goOn(q);
      if (hadTurn[p]) turn[p]!++;
      hadTurn[p] = finished = false;
      darts = 0;
      atStart = left[p]!;
    },
    dart(p, d) {
      darts++;
      const before = left[p]!;
      const points = segmentValue(d.segment);
      const after = before - points;
      const base = { points, remainingBefore: before };
      const isBust = after < 0 || after === 1 || (after === 0 && !isValidFinish(d.segment, "double"));
      if (isBust) return end(p, { ...base, marks: 0 }, true);
      left[p] = after;
      finished = after === 0;
      if (finished) return end(p, { ...base, marks: 1 }, false);
      return darts < DARTS_PER_TURN ? { ...base, marks: 0, outcome: "ok" } : end(p, { ...base, marks: 0 }, false);
    },
    endTurn: () => (finished ? 1 : 0),
  };
  /** The route for this player with the darts left in the turn, or null. */
  const routeFor = (p: number, dartsLeft: number): Segment[] | null =>
    dartsLeft > 0 && left[p]! > 1 ? suggestCheckout(left[p]!, dartsLeft, "double") : null;
  return { scorer, rounds, finish, left, turn, routeFor };
}
