import type { Segment } from "./segment";

export const MIN_PLAYERS = 1;
export const MAX_PLAYERS = 6;
export const DARTS_PER_TURN = 3;
export const MIN_START_SCORE = 2;
export const MAX_START_SCORE = 9999;

export interface X01Config {
  kind: "x01";
  players: string[];
  /** Usually 301 or 501. */
  startScore: number;
  inMode: "straight" | "double";
  /** "double": finish on a double or the bull. "master": also trebles. "straight": any segment. */
  outMode: "double" | "master" | "straight";
}

export interface CricketConfig {
  kind: "cricket";
  players: string[];
  /** "standard": extra marks score for you. "cutthroat": they score for opponents who have not closed. */
  mode: "standard" | "cutthroat";
}

export type GameConfig = X01Config | CricketConfig;

export interface Dart {
  segment: Segment;
  /** Board position in mm when known (camera, or where the board was tapped). */
  x?: number;
  y?: number;
  /** True for a miss filled in because the turn was ended before three darts. */
  auto?: boolean;
}

/**
 * The authoritative record of a game: darts per turn. Turn `t` belongs to player `t % players.length`.
 * The last turn is the current one and may be empty. Everything else is derived from this.
 */
export interface GameLog {
  config: GameConfig;
  turns: Dart[][];
}

export interface DartOutcome extends Dart {
  /** Points this dart scored before any bust (X01), or extra points it earned (Cricket). */
  points: number;
  /** Cricket: marks on a cricket number, including marks beyond closing. */
  marks: number;
  /** X01: remaining score before this dart. */
  remainingBefore?: number;
}

export interface TurnSummary {
  turn: number;
  player: number;
  darts: DartOutcome[];
  /** X01: points deducted this turn (0 on a bust). Cricket: points scored (standard) or given to opponents (cut-throat). */
  scored: number;
  bust: boolean;
  /** The game ended during this turn (in cut-throat Cricket the winner may be another player). */
  win: boolean;
  /** False only for the current turn while it can still take darts. */
  closed: boolean;
}

interface GameStateBase {
  log: GameLog;
  turns: TurnSummary[];
  turnIndex: number;
  currentPlayer: number;
  /** 1-based round number. */
  round: number;
  /** The current turn has three darts, a bust or a win and needs a takeout (next player). */
  turnClosed: boolean;
  finished: boolean;
  winner: number | null;
}

export interface X01State extends GameStateBase {
  kind: "x01";
  remaining: number[];
  opened: boolean[];
  /** Suggested finish for the current player with the darts left in this turn, if there is one. */
  checkout: Segment[] | null;
}

export const CRICKET_TARGETS = [15, 16, 17, 18, 19, 20, 25] as const;

export interface CricketState extends GameStateBase {
  kind: "cricket";
  /** marks[player][i] for CRICKET_TARGETS[i], capped at 3. */
  marks: number[][];
  points: number[];
}

export type GameState = X01State | CricketState;

export const GAME_ERROR_CODES = [
  "invalid-config",
  "game-finished",
  "turn-closed",
  "no-such-dart",
  "nothing-to-undo",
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
