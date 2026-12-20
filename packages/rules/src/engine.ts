import { DARTS_PER_TURN, type Dart, type DartOutcome } from "./types";

export type DartResult = {
  points: number;
  marks: number;
  remainingBefore?: number;
  outcome: "ok" | "bust" | "win";
  /** Who won, when outcome is "win"; defaults to the thrower. */
  winner?: number;
};

/** One game type's scoring for one leg. The driver calls startTurn, then dart for each dart, then endTurn. */
export interface Scorer {
  startTurn(player: number): void;
  dart(player: number, dart: Dart): DartResult;
  /** Called once per turn after its last dart; `bust` reverts the turn. Returns the turn's score. */
  endTurn(player: number, bust: boolean): number;
}

export interface ReplayTurn {
  darts: DartOutcome[];
  raw: Dart[];
  scored: number;
  bust: boolean;
  /** This turn won its leg. */
  win: boolean;
  closed: boolean;
  player: number;
  /** 0-based leg the turn belongs to. */
  leg: number;
  /** Who won the leg in this turn (in cut-throat Cricket, possibly not the thrower). */
  legWinner: number | null;
}

export interface Replay<B> {
  turns: ReplayTurn[];
  /** Match winner, once someone has won `legsToWin` legs. */
  winner: number | null;
  legsWon: number[];
  /** 0-based current leg, and the index of its first turn. */
  leg: number;
  legStartTurn: number;
  /** The scorer (and its state) of the current leg. */
  bundle: B;
}

const MISS: Dart = { segment: "MISS", auto: true };

/** How many full replays have run; for performance tests and diagnostics. */
export const engineStats = { replays: 0 };

/**
 * Plays a turn log through a fresh scorer per leg and normalises it: darts after a bust or win are
 * dropped, turns after the match is won are dropped, and past turns with fewer than three darts are
 * filled with misses. The turn after a leg is won starts the next leg; the first thrower rotates
 * by one player each leg.
 */
export function replay<B extends { scorer: Scorer }>(
  turns: Dart[][],
  players: number,
  legsToWin: number,
  newLeg: () => B,
): Replay<B> {
  engineStats.replays++;
  const out: ReplayTurn[] = [];
  const legsWon = Array<number>(players).fill(0);
  let winner: number | null = null;
  let leg = 0;
  let legStartTurn = 0;
  let bundle = newLeg();
  const source = turns.length > 0 ? turns : [[]];
  for (let t = 0; t < source.length && winner === null; t++) {
    if (t > 0 && out[t - 1]!.win) {
      leg++;
      legStartTurn = t;
      bundle = newLeg();
    }
    const scorer = bundle.scorer;
    const player = (leg + t - legStartTurn) % players;
    const isLast = t === source.length - 1;
    const raw: Dart[] = [];
    const darts: DartOutcome[] = [];
    let bust = false;
    let win = false;
    let closed = false;
    let turnWinner = player;
    scorer.startTurn(player);
    const play = (d: Dart) => {
      raw.push(d);
      const r = scorer.dart(player, d);
      darts.push({
        ...d,
        points: r.points,
        marks: r.marks,
        ...(r.remainingBefore !== undefined && { remainingBefore: r.remainingBefore }),
      });
      if (r.outcome === "bust") bust = closed = true;
      else if (r.outcome === "win") {
        win = closed = true;
        turnWinner = r.winner ?? player;
      } else if (raw.length === DARTS_PER_TURN) closed = true;
    };
    for (const d of source[t]!) {
      if (closed) break;
      play(d);
    }
    if (!closed && !isLast) {
      while (!closed) play(MISS);
    }
    const scored = scorer.endTurn(player, bust);
    if (win) {
      legsWon[turnWinner]!++;
      if (legsWon[turnWinner]! >= legsToWin) winner = turnWinner;
    }
    out.push({ darts, raw, scored, bust, win, closed, player, leg, legWinner: win ? turnWinner : null });
  }
  return { turns: out, winner, legsWon, leg, legStartTurn, bundle };
}
