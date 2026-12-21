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
 * progress is worked out each time. Keyed by id and last update; at most `max` games and about
 * `maxBytes` in all, least recently used first out: a long match's heatmap points make one entry up to a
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

  /** Estimated bytes held. */
  get bytes(): number {
    return this.total;
  }
}

/**
 * About how much memory a game's facts take, without serialising them: heatmap points are most of it,
 * then segment counts and doubles. An estimate, kept cheap because it runs for every game cached.
 */
export function factsBytes(f: GameFacts): number {
  let n = 512;
  for (const s of f.stats) n += 400 + s.heat.length * 64 + Object.keys(s.segments).length * 32;
  for (const d of f.doubles) n += Object.keys(d).length * 48;
  return n;
}
