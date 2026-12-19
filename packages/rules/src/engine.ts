import { DARTS_PER_TURN, type Dart, type DartOutcome } from "./types";

export type DartResult = {
  points: number;
  marks: number;
  remainingBefore?: number;
  outcome: "ok" | "bust" | "win";
  /** Who won, when outcome is "win"; defaults to the thrower. */
  winner?: number;
};

/** One game type's scoring. The driver calls startTurn, then dart for each dart, then endTurn. */
export interface Scorer {
  startTurn(player: number): void;
  dart(player: number, dart: Dart): DartResult;
  /** Called once per turn after its last dart; `bust` reverts the turn. Returns the turn's score. */
  endTurn(player: number, bust: boolean): number;
}

export interface Replay {
  turns: {
    darts: DartOutcome[];
    raw: Dart[];
    scored: number;
    bust: boolean;
    win: boolean;
    closed: boolean;
  }[];
  winner: number | null;
}

const MISS: Dart = { segment: "MISS", auto: true };

/**
 * Plays a turn log through a scorer and normalises it: darts after a bust or win are dropped,
 * turns after the winning turn are dropped, and past turns with fewer than three darts are
 * filled with misses.
 */
export function replay(turns: Dart[][], players: number, scorer: Scorer): Replay {
  const out: Replay["turns"] = [];
  let winner: number | null = null;
  const source = turns.length > 0 ? turns : [[]];
  for (let t = 0; t < source.length && winner === null; t++) {
    const player = t % players;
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
    if (win) winner = turnWinner;
    out.push({ darts, raw, scored, bust, win, closed });
  }
  return { turns: out, winner };
}
