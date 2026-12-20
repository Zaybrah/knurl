import {
  doubleAttempts,
  gameState,
  gameTie,
  playerStats,
  turnDarts,
  type DoubleRecords,
  type PlayerStats,
} from "@knurl/rules";
import type { GameRecord } from "./store";

/** What the history and stats endpoints need from a game: worked out by replaying its whole log. */
export interface GameFacts {
  legsToWin: number;
  legsWon: number[];
  winner: number | null;
  /** A shared top score (Bob's 27): nobody won, though `winner` names the first of them. */
  tie: { players: number[]; score: number } | null;
  /** Darts thrown in the game, all players. */
  darts: number;
  stats: PlayerStats[];
  /** Per seat, darts aimed at each double where the target is known (see doubleAttempts). */
  doubles: DoubleRecords[];
}

export function gameFacts(g: GameRecord): GameFacts {
  const s = gameState(g.log);
  return {
    legsToWin: s.legsToWin,
    legsWon: s.legsWon,
    winner: s.winner,
    tie: gameTie(s),
    darts: s.turns.reduce((n, t) => n + turnDarts(t), 0),
    stats: playerStats(s),
    doubles: doubleAttempts(s),
  };
}

/**
 * Facts of finished and abandoned games, which never change, so the history and stats pages don't replay
 * the same games on every request (a room of long matches costs a few hundred ms of CPU). A game in
 * progress is worked out each time. Keyed by id and last update; at most `max` games, least recently
 * used first out (a long match's heatmap points make an entry up to a few hundred KB).
 */
export class GameFactsCache {
  private readonly entries = new Map<string, { updatedAt: number; facts: GameFacts }>();
  constructor(private readonly max = 200) {}

  get(g: GameRecord): GameFacts {
    if (g.status === "active") return gameFacts(g);
    const hit = this.entries.get(g.id);
    if (hit && hit.updatedAt === g.updatedAt) {
      this.entries.delete(g.id);
      this.entries.set(g.id, hit);
      return hit.facts;
    }
    const facts = gameFacts(g);
    this.entries.delete(g.id);
    this.entries.set(g.id, { updatedAt: g.updatedAt, facts });
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return facts;
  }

  get size(): number {
    return this.entries.size;
  }
}
