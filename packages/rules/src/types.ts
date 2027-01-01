import type { Segment } from "./segment";

export const MIN_PLAYERS = 1;
export const MAX_PLAYERS = 6;
/** One match can be played from two homes, each at its own board. */
export const MAX_BOARDS = 2;
export const DARTS_PER_TURN = 3;
export const MIN_START_SCORE = 2;
export const MAX_START_SCORE = 9999;
/** A match is "first to N legs", N from 1 to MAX_LEGS. */
export const MAX_LEGS = 11;
/**
 * So many turns the server allows in a leg. Cricket with six players who seldom hit anything often takes more than 300, and
 * hardly ever 800.
 */
export const maxTurnsPerLeg = (players: number): number => 300 + 150 * Math.max(0, players - 2);
/** And in a whole match. A long 4-player match of first to 5 needs about 1,300. */
export const MAX_TURNS_PER_GAME = 1500;

export interface X01Config {
  kind: "x01";
  players: string[];
  /** At which board each of them throws: see boardOf. */
  boards?: number[] | undefined;
  /** Usually 301 or 501. */
  startScore: number;
  inMode: "straight" | "double";
  /** "double": finish on a double or the bull. "master": also trebles. "straight": any segment. */
  outMode: "double" | "master" | "straight";
  /** First to this many legs wins; default 1 (a single leg). */
  legs?: number;
  /** One of the players is the computer. Its name says nothing: a person can have any name. */
  computer?: ComputerPlayer | undefined;
  /** Everybody throws one dart at the bull first, and whoever is closest starts: see BullLog. */
  bull?: true | undefined;
}

export interface ComputerPlayer {
  /** Its index in `players`. */
  player: number;
  /**
   * What it scores with three darts on average in 501 (see computerSpread). In Cricket it is about as good as a person with
   * that average (see cricket-level.ts).
   */
  average: number;
}

export interface CricketConfig {
  kind: "cricket";
  players: string[];
  /** At which board each of them throws: see boardOf. */
  boards?: number[] | undefined;
  /** "standard": extra marks score for you. "cutthroat": they score for opponents who have not closed. */
  mode: "standard" | "cutthroat";
  /** First to this many legs wins; default 1 (a single leg). */
  legs?: number;
  /** One of the players is the computer, as in X01. */
  computer?: ComputerPlayer | undefined;
  /** Everybody throws one dart at the bull first, and whoever is closest starts: see BullLog. */
  bull?: true | undefined;
}

/** Practice: hit 1 to 20, then the bull. */
export interface ClockConfig {
  kind: "clock";
  players: string[];
  /** At which board each of them throws: see boardOf. */
  boards?: number[] | undefined;
  /** Which hits count: any segment of the number, only its double, or only its treble (the bull: double bull). */
  mode: "any" | "doubles" | "trebles";
  /** First to this many legs wins; default 1 (a single leg). */
  legs?: number;
}

/** Practice for doubles: 21 rounds at D1 to D20 and the double bull, starting on 27. Always a single leg. */
export interface Bobs27Config {
  kind: "bobs27";
  players: string[];
  /** At which board each of them throws: see boardOf. */
  boards?: number[] | undefined;
  /** Always 1: validateConfig refuses anything else. */
  legs?: number;
}

/**
 * Practice for finishing: the same random finishes for every player, one visit each, under double out.
 * Always a single leg.
 */
export interface CheckoutConfig {
  kind: "checkout";
  players: string[];
  /** At which board each of them throws: see boardOf. */
  boards?: number[] | undefined;
  /** Which finishes: up to 60, 61 to 100, or 101 to 170 (see CHECKOUT_RANGES). */
  range: "low" | "mid" | "high";
  /** How many finishes each player gets (the protocol's default is CHECKOUT_ROUNDS, 10). */
  rounds: number;
  /** Deals the finishes (see checkoutTargets): the same seed gives the same finishes everywhere. */
  seed: number;
  /** Always 1: validateConfig refuses anything else. */
  legs?: number;
}

export type GameConfig = X01Config | CricketConfig | ClockConfig | Bobs27Config | CheckoutConfig;

/** As an object, so that the compiler misses a kind that isn't here. */
const KINDS: Record<GameConfig["kind"], true> = { x01: true, cricket: true, clock: true, bobs27: true, checkout: true };
/** The games that this version can play. After going back a version, a saved game can be another one. */
export const GAME_KINDS = Object.keys(KINDS) as GameConfig["kind"][];

/** The computer, when it is one of the players. It plays X01 and Cricket. */
export const computerOf = (config: GameConfig): ComputerPlayer | undefined =>
  config.kind === "x01" || config.kind === "cricket" ? config.computer : undefined;

/** Whether this player (an index in `players`) is the computer. */
export const isComputer = (config: GameConfig, player: number): boolean => computerOf(config)?.player === player;

/** The board where this player (an index in `players`) throws, 1 or 2. Without `boards` there is only one. */
export const boardOf = (config: GameConfig, player: number): number => config.boards?.[player] ?? 1;

/** Around the Clock's targets in order: 1 to 20, then the bull. */
export const CLOCK_TARGETS = [...Array.from({ length: 20 }, (_, i) => i + 1), 25] as const;
export const BOBS27_START = 27;
export const BOBS27_ROUNDS = 21;

/**
 * A visit entered as its total instead of dart by dart (X01 only). Which darts hit is not known, so it
 * adds nothing to segment counts, the heatmap or checkout rates.
 */
export interface EnteredVisit {
  /** Points scored; 0 for a bust. */
  total: number;
  /** Darts thrown: 3, or fewer when the visit won the leg. */
  darts: number;
  bust?: true;
}

/** One visit in a log: the darts as thrown, or a total entered in one go. */
export type Turn = Dart[] | EnteredVisit;

export const isEntered = (t: Turn): t is EnteredVisit => !Array.isArray(t);

/** Darts thrown in a turn so far. */
export const dartsIn = (t: Turn): number => (Array.isArray(t) ? t.length : t.darts);

export interface Dart {
  segment: Segment;
  /** Board position in mm when known (camera, or where the board was tapped). */
  x?: number;
  y?: number;
  /** True for a miss filled in because the turn was ended before three darts. */
  auto?: boolean;
}

/**
 * The authoritative record of a game (a match of one or more legs): darts per turn, all legs in a row.
 * The turn after a leg-winning turn starts the next leg, and each leg's first thrower moves one place
 * along. The last turn is the current one and may be empty. Everything else is derived from this.
 */
export interface GameLog {
  config: GameConfig;
  turns: Turn[];
}

export interface DartOutcome extends Dart {
  /** Points this dart scored before any bust (X01), or extra points it earned (Cricket). */
  points: number;
  /** Cricket: marks on a cricket number, including marks beyond closing. Practice games: 1 for a hit on the target (checkout practice: the dart that checked out). */
  marks: number;
  /** X01 and checkout practice: what was left before this dart. */
  remainingBefore?: number;
}

export interface TurnSummary {
  turn: number;
  player: number;
  /** 0-based leg. */
  leg: number;
  /** The darts as thrown; empty for a visit entered as a total. */
  darts: DartOutcome[];
  /** Set for a visit entered as a total. */
  entered?: EnteredVisit;
  /** X01: points deducted this turn (0 on a bust). Cricket: points scored (standard) or given to opponents (cut-throat). */
  scored: number;
  bust: boolean;
  /** A leg ended during this turn (in cut-throat Cricket the winner may be another player). */
  win: boolean;
  legWinner: number | null;
  /** False only for the current turn while it can still take darts. */
  closed: boolean;
}

/** Darts thrown in a turn, also for a visit entered as a total. */
export const turnDarts = (t: Pick<TurnSummary, "darts" | "entered">): number => t.entered?.darts ?? t.darts.length;

/** One player's totals over a set of turns: enough to build PlayerStats without the turns themselves. */
export interface PlayerTotals {
  darts: number;
  /** Sum of turn scores. */
  scored: number;
  /** The player's first three turns of each leg. */
  first9Darts: number;
  first9Scored: number;
  bestTurn: number;
  bestTurnMarks: number;
  /** Turns scoring 100 or more, and exactly 180. */
  tons: number;
  maxes: number;
  /** X01 darts thrown at a one-dart finish, and turns that won a leg; visits entered as totals are left out. */
  checkoutAttempts: number;
  checkouts: number;
  marks: number;
}

/**
 * The current leg of a game, with just enough about the turns before it to derive the same state as
 * the whole log: what a state message carries, so its size does not grow with the length of a match.
 */
export interface LegWindow {
  config: GameConfig;
  /** Global index of the first turn here, the first turn of the current leg. */
  firstTurn: number;
  /** The current leg (0-based), and the legs each player won before it. */
  leg: number;
  legsWon: number[];
  /** Darts per turn from firstTurn on; the last turn is the current one. */
  turns: Turn[];
  /** The turn before firstTurn (the end of the previous leg), if any. */
  previous: TurnSummary | null;
  /** Each player's totals over the turns before firstTurn. */
  earlier: PlayerTotals[];
}

interface GameStateBase {
  /** For a state derived from a LegWindow, holds only the window's turns. */
  log: GameLog;
  /** The turns from firstTurn on, with their global index in `turn`. The last is the current turn. */
  turns: TurnSummary[];
  /** Global index of turns[0]: 0 for a whole log, the current leg's first turn for a window. */
  firstTurn: number;
  /** Global index of the current leg's first turn. */
  legStartTurn: number;
  /** The turn before the current one, wherever it is. */
  previousTurn: TurnSummary | null;
  /** For a window: each player's totals before firstTurn, which playerStats adds in. */
  earlier: PlayerTotals[] | null;
  /** Global index of the current turn. */
  turnIndex: number;
  currentPlayer: number;
  /** 1-based round number within the current leg. */
  round: number;
  /** First to this many legs. */
  legsToWin: number;
  /** 0-based current leg. */
  leg: number;
  legsWon: number[];
  /** Set when the current turn won a leg: who won it. With the match not over, a takeout starts the next leg. */
  legWinner: number | null;
  /** The current turn has three darts, a bust or a win and needs a takeout (next player). */
  turnClosed: boolean;
  /** The match is over. */
  finished: boolean;
  winner: number | null;
}

export interface X01State extends GameStateBase {
  kind: "x01";
  remaining: number[];
  opened: boolean[];
  /** Remaining scores in the current leg. Suggested finish for the current player with the darts left, if any. */
  checkout: Segment[] | null;
}

export const CRICKET_TARGETS = [15, 16, 17, 18, 19, 20, 25] as const;

export interface CricketState extends GameStateBase {
  kind: "cricket";
  /** In the current leg: marks[player][i] for CRICKET_TARGETS[i], capped at 3. */
  marks: number[][];
  points: number[];
}

export interface ClockState extends GameStateBase {
  kind: "clock";
  /** In the current leg, per player: the index in CLOCK_TARGETS of the next target (CLOCK_TARGETS.length when done). */
  next: number[];
}

export interface Bobs27State extends GameStateBase {
  kind: "bobs27";
  scores: number[];
  /** Rounds each player has played (BOBS27_ROUNDS when done). */
  rounds: number[];
  /** Players at 0 or below: their turns are skipped. */
  out: boolean[];
}

export interface CheckoutState extends GameStateBase {
  kind: "checkout";
  /** The finishes in order, the same for every player. */
  targets: number[];
  /** Checkouts per player. */
  made: number[];
  /** Finishes each player has had (targets.length when done). */
  played: number[];
  /** What the current visit has left to finish (0 once it checked out; after a bust, what it had before). */
  left: number;
  /** A route for it with the darts left in the visit, or null. */
  route: Segment[] | null;
}

export type GameState = X01State | CricketState | ClockState | Bobs27State | CheckoutState;

export const GAME_ERROR_CODES = [
  "invalid-config",
  "game-finished",
  "turn-closed",
  "no-such-dart",
  "nothing-to-undo",
  "invalid-visit",
] as const;
export type GameErrorCode = (typeof GAME_ERROR_CODES)[number];

export class GameError extends Error {
  constructor(
    readonly code: GameErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GameError";
  }
}
