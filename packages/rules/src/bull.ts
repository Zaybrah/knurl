import { BOARD } from "./board";
import { startingWith, validateConfig } from "./game";
import { DARTS_PER_TURN, GameError, type GameConfig } from "./types";

/** With less between the two closest darts than this, people say who was closest: a camera's points can be a few mm off. */
export const BULL_APART_MM = 8;

/** How far a dart landed from the middle of the bull. */
export interface BullDart {
  mm: number;
  /** When cameras don't agree where it is: the nearest and the furthest that it can be. */
  least?: number;
  most?: number;
}

/** Why some throw again: they are in the bull, almost equally close, or nobody hit the board. */
export type BullAgain = "bull" | "close" | "missed";

/**
 * One dart each at the bull, before a game: whoever is closest starts it. This is no part of that game, so its darts are in
 * no score and no statistics. Players are places in `config.players`.
 */
export interface BullLog {
  /** Of the game that follows. */
  config: GameConfig;
  round: number;
  /** Who throw in this round, in order. */
  throwers: number[];
  /** What the cameras measured in this round: the first is of the first thrower, and so on. */
  darts: BullDart[];
  /** Per player, what was measured in the last round that they threw in. */
  before: (number | null)[];
  /** The cameras missed something in this round, so they don't know any more whose dart is whose. */
  byHand?: true;
  /** The darts of the round before have to come out first. */
  clears?: BullAgain;
  /** These are almost equally close: people have to say it. */
  asks?: number[];
  starts?: number;
  /** The cameras decided that, and no person. */
  measured?: true;
  /** Somebody went back to the setup of the game. */
  stopped?: true;
}

export function newBull(config: GameConfig): BullLog {
  validateConfig(config);
  if (!("bull" in config) || !config.bull) throw new GameError("invalid-config", "Nobody throws for the bull here");
  const throwers = config.players.map((_, i) => i);
  return { config, round: 0, throwers, darts: [], before: throwers.map(() => null) };
}

/** Whether a camera can measure this round: all darts have to fit in one visit. */
export const canMeasure = ({ throwers, byHand }: BullLog): boolean => !byHand && throwers.length <= DARTS_PER_TURN;

/** Per player, how far their last dart was, or null when nobody knows. */
export function bullDistances({ throwers, darts, before, byHand, starts, measured }: BullLog): (number | null)[] {
  // What a person says can be because the distances were wrong.
  if (byHand || (starts !== undefined && !measured)) return before.map(() => null);
  return before.map((mm, player) => {
    const i = throwers.indexOf(player);
    return i < 0 ? mm : (darts[i]?.mm ?? null);
  });
}

/**
 * What the cameras make of a round: a result, a question or another round. The same log while a dart is missing. `hadMore`:
 * they saw more darts than there are people, so one of them was no dart, or somebody threw twice.
 */
export function decideBull(log: BullLog, hadMore = false): BullLog {
  const { throwers, darts } = log;
  if (darts.length < throwers.length) return log;
  if (hadMore) return bullAsks(log, throwers);
  const all = throwers.map((player, i) => {
    const { mm, least = mm, most = mm } = darts[i]!;
    return { player, least, most };
  });
  if (all.every((d) => d.least > BOARD.doubleOuter)) return bullAgain(log, throwers, "missed");
  const best = Math.min(...all.map((d) => d.most));
  const isIn = (d: { most: number }) => d.most <= BOARD.innerBull;
  const closest = all.filter((d) => d.least < best + BULL_APART_MM);
  const players = closest.map((d) => d.player);
  if (players.length === 1) return bullStarts(log, players[0]!, true);
  return closest.every(isIn) ? bullAgain(log, players, "bull") : bullAsks(log, players);
}

/** Without the answers to this round, for the next step. */
const open = ({ config, round, throwers, darts, before, byHand }: BullLog): BullLog => ({
  ...{ config, round, throwers, darts, before },
  ...(byHand && { byHand }),
});

/** Nobody knows any more whose dart is whose, so people say who was closest in this round. */
export const bullByHand = (log: BullLog): BullLog => ({ ...open(log), byHand: true });

export const bullStopped = (log: BullLog): BullLog => ({ ...open(log), stopped: true });

/** The board is empty, so the round can begin. */
export const bullIsClear = (log: BullLog): BullLog => open(log);

export const bullAsks = (log: BullLog, players: number[]): BullLog => ({ ...open(log), asks: players });

export const bullAgain = (log: BullLog, players: number[], why: BullAgain): BullLog => ({
  config: log.config,
  round: log.round + 1,
  throwers: players,
  darts: [],
  before: bullDistances(log),
  clears: why,
});

export function bullStarts(log: BullLog, player: number, measured = false): BullLog {
  if (!log.config.players[player]) throw new GameError("invalid-config", "There is no such player");
  return { ...open(log), starts: player, ...(measured && { measured }) };
}

/** Whoever is closest starts, and the others keep their order. */
export const gameAfterBull = ({ config }: BullLog, starts: number): GameConfig => startingWith(config, starts);
