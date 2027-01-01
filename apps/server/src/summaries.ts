import {
  doubleAttempts,
  highestFinish,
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
  /** In practice with finishes, per seat: the highest one that was made. */
  highest: (number | null)[] | null;
  /** The seat of who threw a Shanghai. */
  shanghai: number | null;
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
    highest: s.kind === "checkout" ? s.rounds.map(highestFinish) : null,
    shanghai: s.kind === "scoring" ? s.shanghai : null,
  };
}

/**
 * Facts of finished and abandoned games, which never change, so the history and stats pages don't replay
 * the same games on every request (a room of long matches costs a few hundred ms of CPU). A game in
 * progress is worked out each time. Keyed by id and last update; at most `max` games and at most
 * `maxBytes` by factsBytes' upper estimate, least recently used first out: a long match's heatmap points make one entry up to a
 * few hundred KB, so the count alone doesn't bound the memory.
 */
export class GameFactsCache {
  private readonly entries = new Map<string, { updatedAt: number; facts: GameFacts; bytes: number }>();
  private total = 0;
  constructor(
    private readonly max = 200,
    private readonly maxBytes = 16 * 1024 * 1024,
  ) {}

  get(g: GameRecord): GameFacts {
    if (g.status === "active") return gameFacts(g);
    const hit = this.entries.get(g.id);
    if (hit && hit.updatedAt === g.updatedAt) {
      this.entries.delete(g.id);
      this.entries.set(g.id, hit);
      return hit.facts;
    }
    const facts = gameFacts(g);
    this.remove(g.id);
    const bytes = factsBytes(facts);
    // One game too big for the whole cache isn't kept.
    if (bytes > this.maxBytes) return facts;
    this.entries.set(g.id, { updatedAt: g.updatedAt, facts, bytes });
    this.total += bytes;
    while (this.entries.size > this.max || this.total > this.maxBytes) this.remove(this.entries.keys().next().value!);
    return facts;
  }

  private remove(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    this.total -= e.bytes;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Bytes held, by factsBytes' upper estimate. */
  get bytes(): number {
    return this.total;
  }
}

/**
 * An upper estimate of the heap a game's facts retain, without serialising them (it runs for every game
 * cached). Measured with node --expose-gc over 60 games of each shape (x01 with and without positions,
 * 4-player Cricket, Around the Clock, Bob's 27, short games), the retained heap was 7.5 to 99 KB per
 * game: a heatmap point costs about 90 to 100 bytes, and each player about 3 to 4 KB before any. These
 * constants stay above every measured case, so a 16 MB cap holds at most about 16 MB.
 */
export function factsBytes(f: GameFacts): number {
  let n = 1024;
  for (const s of f.stats) n += 4096 + s.heat.length * 112 + Object.keys(s.segments).length * 48;
  for (const d of f.doubles) n += Object.keys(d).length * 64;
  return n;
}
