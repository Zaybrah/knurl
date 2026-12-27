import { atLevel } from "./level";

/**
 * How many marks per round people hit in Cricket beside their average in 01: the lowest numbers of each rating of
 * DARTSLIVE. Both only count the first part of a leg: 01 until 80% of the score is gone, and Cricket until six numbers are
 * closed. Source: https://dartsalive.blogspot.com/2013/05/dartslive-rating-and-flights.html
 *
 * It is an estimate for us: a large system, but on soft-tip boards, and we have no games of our own yet to compare it with.
 * Below 40 it only says less than 1.3, so there it is the line down to nothing.
 */
export const PEOPLE_IN_CRICKET: readonly (readonly [average: number, marks: number])[] = [
  [0, 0],
  [40, 1.3],
  [45, 1.5],
  [50, 1.7],
  [55, 1.9],
  [60, 2.1],
  [65, 2.3],
  [70, 2.5],
  [75, 2.7],
  [80, 2.9],
  [85, 3.1],
  [90, 3.3],
  [95, 3.5],
  [102, 3.75],
  [109, 4],
  [116, 4.25],
  [123, 4.5],
  [130, 4.75],
];

/**
 * How far the computer's darts land from where it aims in Cricket, in mm, for each level (see atLevel). It then hits as
 * many marks as people do who have its average in 501: with the hand of X01 it would hit a third more. Worked out by
 * playing: cricket-level.test.ts does that again, so new numbers above need new ones here.
 *
 * Never weaker than the hand of level 20 in X01, or a leg could go on for too long. So 20 and 25 hit a little more than the
 * people above.
 */
const SPREAD_MM: readonly number[] = [
  60.68, 60.68, 54.97, 47.76, 40.79, 33.45, 28.21, 24.38, 21.8, 19.73, 18.13, 16.81, 15.65, 14.64, 13.72, 13.01, 12.31,
];

export const cricketSpread = (average: number): number => atLevel(SPREAD_MM, average);
