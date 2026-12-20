import type { Scorer } from "./engine";
import type { Segment } from "./segment";
import { BOBS27_ROUNDS, BOBS27_START, DARTS_PER_TURN, type Bobs27Config } from "./types";

/** The double a Bob's 27 round aims at: D1 to D20, then the double bull. */
export function bobs27Target(round: number): { segment: Segment; value: number } {
  return round < 20 ? { segment: `D${(round + 1) as 1}`, value: 2 * (round + 1) } : { segment: "DB", value: 50 };
}

/**
 * Bob's 27: everyone starts on 27 and plays 21 rounds, one per visit, at D1 to D20 and then the double
 * bull. Each hit adds the double's value; a round without a hit subtracts it. A player at 0 or below is
 * out, and their later turns are skipped. The leg ends when every player has played all rounds or is
 * out; the highest score wins. On a tie `winner` is the first of them in the throwing order, and gameTie says
 * who shares the score.
 */
export function bobs27Scorer(config: Bobs27Config) {
  const n = config.players.length;
  const scores = Array<number>(n).fill(BOBS27_START);
  /** Rounds each player has played. */
  const rounds = Array<number>(n).fill(0);
  const out = Array<boolean>(n).fill(false);
  let darts = 0;
  let hits = 0;
  let turnStart = 0;
  const done = (p: number) => out[p]! || rounds[p]! >= BOBS27_ROUNDS;
  const scorer: Scorer = {
    skips: done,
    emptyPastTurnsSatOut: true,
    startTurn(p) {
      darts = 0;
      hits = 0;
      turnStart = scores[p]!;
    },
    dart(p, d) {
      const { segment, value } = bobs27Target(rounds[p]!);
      darts++;
      const hit = d.segment === segment;
      if (hit) {
        hits++;
        scores[p]! += value;
      }
      const result = { points: hit ? value : 0, marks: hit ? 1 : 0 };
      if (darts < DARTS_PER_TURN) return { ...result, outcome: "ok" };
      // The round is over.
      if (hits === 0) scores[p]! -= value;
      rounds[p]!++;
      if (scores[p]! <= 0) out[p] = true;
      if (![...Array(n).keys()].every(done)) return { ...result, outcome: "ok" };
      const winner = scores.indexOf(Math.max(...scores));
      return { ...result, outcome: "win", winner };
    },
    endTurn(p) {
      return scores[p]! - turnStart;
    },
  };
  return { scorer, scores, rounds, out };
}
