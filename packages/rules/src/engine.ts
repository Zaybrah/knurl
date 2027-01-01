import { DARTS_PER_TURN, type Dart, type DartOutcome, type EnteredVisit, type Turn } from "./types";

export type DartResult = {
  points: number;
  marks: number;
  remainingBefore?: number;
  /** "done": the turn is over (as after its third dart), without a bust or a win. */
  outcome: "ok" | "bust" | "win" | "done";
  /** Who won, when outcome is "win"; defaults to the thrower. */
  winner?: number;
  /** With outcome "win": the dart also busted (checkout practice's last visit can end the game on a bust). */
  bust?: boolean;
};

/** One game type's scoring for one leg. The driver calls startTurn, then dart for each dart, then endTurn. */
export interface Scorer {
  startTurn(player: number): void;
  dart(player: number, dart: Dart): DartResult;
  /**
   * A player who has no turn now (out of a Bob's 27): their turn is closed at once, without darts, and
   * when it is the last turn the next one starts by itself.
   */
  skips?(player: number): boolean;
  /**
   * A past turn with no darts is one the player sat out, not a visit of misses. takeout writes the misses
   * of a visit out, so in a log this only comes from skips; a correction that brings a player back (no
   * longer out) then leaves those turns unplayed instead of turning them into missed rounds.
   */
  emptyPastTurnsSatOut?: boolean;
  /**
   * What this player aims at in the turn that has begun, when that depends on how earlier turns went. A correction that
   * changes it takes away the darts of that turn and all after it (see correctDart): they were thrown at something else.
   */
  goal?(player: number): string;
  /** A whole visit entered as a total. Without this, an entered visit scores nothing. */
  visit?(player: number, visit: EnteredVisit): DartResult;
  /** Called once per turn after its last dart; `bust` reverts the turn. Returns the turn's score. */
  endTurn(player: number, bust: boolean): number;
}

export interface ReplayTurn {
  darts: DartOutcome[];
  /** The turn as the log holds it, without darts that no longer count. */
  raw: Turn;
  entered?: EnteredVisit;
  scored: number;
  bust: boolean;
  /** This turn won its leg. */
  win: boolean;
  closed: boolean;
  player: number;
  /** 0-based leg the turn belongs to. */
  leg: number;
  /** See Scorer. */
  goal?: string;
  /** Who won the leg in this turn (in cut-throat Cricket, possibly not the thrower). */
  legWinner: number | null;
}

/** Where a replay starts when it does not start at the beginning of the match: the first turn of a leg. */
export interface ReplayStart {
  /** Global index of the first turn. */
  turn: number;
  leg: number;
  /** Legs won per player before this leg. */
  legsWon: number[];
}

export interface Replay<B> {
  turns: ReplayTurn[];
  /** Match winner, once someone has won `legsToWin` legs. */
  winner: number | null;
  legsWon: number[];
  /** 0-based current leg, and the global index of its first turn. */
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
  turns: Turn[],
  players: number,
  legsToWin: number,
  newLeg: () => B,
  start?: ReplayStart,
): Replay<B> {
  engineStats.replays++;
  const out: ReplayTurn[] = [];
  const legsWon = start ? [...start.legsWon] : Array<number>(players).fill(0);
  let winner: number | null = null;
  let leg = start?.leg ?? 0;
  const first = start?.turn ?? 0;
  let legStartTurn = first;
  let bundle = newLeg();
  const source: Turn[] = turns.length > 0 ? [...turns] : [[]];
  let started = 0;
  for (let i = 0; i < source.length && winner === null; i++) {
    const t = first + i;
    if (i > 0 && out[i - 1]!.win) {
      leg++;
      legStartTurn = t;
      bundle = newLeg();
    }
    const scorer = bundle.scorer;
    const player = (leg + t - legStartTurn) % players;
    const isLast = i === source.length - 1;
    const raw: Dart[] = [];
    const darts: DartOutcome[] = [];
    let bust = false;
    let win = false;
    let closed = false;
    let turnWinner = player;
    scorer.startTurn(player);
    const goal = scorer.goal?.(player);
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
      else if (r.outcome === "done") closed = true;
      else if (r.outcome === "win") {
        win = closed = true;
        turnWinner = r.winner ?? player;
        if (r.bust) bust = true;
      } else if (raw.length === DARTS_PER_TURN) closed = true;
    };
    const turn = source[i]!;
    let entered: EnteredVisit | undefined;
    const empty = Array.isArray(turn) && turn.length === 0;
    const satOut = scorer.skips?.(player) || (scorer.emptyPastTurnsSatOut === true && empty && !isLast);
    if (satOut) {
      // Darts a log holds for a skipped turn (a correction made the player out earlier) don't count.
      closed = true;
    } else if (Array.isArray(turn)) {
      for (const d of turn) {
        if (closed) break;
        play(d);
      }
      if (!closed && !isLast) {
        while (!closed) play(MISS);
      }
    } else {
      entered = turn;
      closed = true;
      const r = scorer.visit?.(player, turn);
      if (r?.outcome === "bust") bust = true;
      else if (r?.outcome === "win") {
        win = true;
        turnWinner = r.winner ?? player;
      }
    }
    const scored = scorer.endTurn(player, bust);
    if (win) {
      legsWon[turnWinner]!++;
      if (legsWon[turnWinner]! >= legsToWin) winner = turnWinner;
    }
    out.push({
      darts,
      raw: entered ?? raw,
      ...(entered && { entered }),
      scored,
      bust,
      win,
      closed,
      player,
      leg,
      ...(goal !== undefined && { goal }),
      legWinner: win ? turnWinner : null,
    });
    // Nobody waits on a turn that is sat out: the next player's starts. Bounded, as someone is still in.
    if (satOut && isLast && !win && started < players) {
      source.push([]);
      started++;
    }
  }
  return { turns: out, winner, legsWon, leg, legStartTurn, bundle };
}
