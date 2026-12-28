import { MinuteLimit } from "./minute-limit";

/** After a no, a device waits so long before it can ask again. */
export const REST_MS = 60_000;
/** After so many, nobody at that address can ask any more in this match. */
export const MAX_NOES = 3;
/** Questions about a board that one address may ask in a minute, and a whole match can get. */
const ASKS_PER_MINUTE = 10;
const ASKS_PER_MATCH = 30;
/** So many of each address don't count for the match, so a few that ask all the time can't keep the others from it. */
const FREE_PER_MINUTE = 3;
/** The most pairs of address and match that are remembered. */
const MAX_KNOWN = 10_000;

/** What a device hears after a no. `by`: the board that said it. `until`: when it can ask again. */
export interface Denied {
  by: number;
  times: number;
  until: number;
  /** It was let in, and somebody at that board took it out. */
  out?: true;
}

/**
 * Keeps somebody with the code of a match from asking for a board all evening. By address, because whoever comes in again
 * is a new device. In memory only: an address is never written down. Everybody in one home has the same one, so it counts
 * for this match alone, and whoever has a key never has to ask.
 */
export class AskLimit {
  private readonly noes = new Map<string, Denied>();
  /** The address of each device that the other home let in. */
  private readonly guests = new Map<string, string>();
  private readonly free: MinuteLimit;
  private readonly asks: MinuteLimit;
  private readonly inMatch: MinuteLimit;

  constructor(private readonly now: () => number = Date.now) {
    this.free = new MinuteLimit(FREE_PER_MINUTE, now);
    this.asks = new MinuteLimit(ASKS_PER_MINUTE, now);
    this.inMatch = new MinuteLimit(ASKS_PER_MATCH, now);
  }

  denied(room: string, address: string): Denied | undefined {
    return this.noes.get(`${room} ${address}`);
  }

  /**
   * Whether a device can ask now. `since`: when it came into the room. `isAnother`: the one that got the no is still there
   * beside it. Somebody else at that address doesn't have to wait for that.
   */
  allows(room: string, address: string, { since, isAnother }: { since: number; isAnother: boolean }): boolean {
    const key = `${room} ${address}`;
    const no = this.noes.get(key);
    if (no && no.times >= MAX_NOES) return false;
    if (no && this.now() < no.until && !isAnother && since >= no.until - REST_MS) return false;
    return this.asks.allows(key) && (this.free.allows(key) || this.inMatch.allows(room));
  }

  saidNo(room: string, address: string, by: number, out = false): void {
    const key = `${room} ${address}`;
    const times = (this.noes.get(key)?.times ?? 0) + 1;
    this.noes.delete(key);
    this.noes.set(key, { by, times, until: this.now() + REST_MS, ...(out && { out: true as const }) });
    forgetOldest(this.noes);
  }

  letIn(guest: string, address: string): void {
    this.guests.set(guest, address);
    forgetOldest(this.guests);
  }

  /** Somebody at board `by` took this one out. That is a no as well, also when it isn't there now. */
  tookOut(room: string, guest: string, by: number): void {
    const address = this.guests.get(guest);
    this.guests.delete(guest);
    if (address !== undefined) this.saidNo(room, address, by, true);
  }

  /** Forgets what no longer matters. */
  cleanup(): void {
    this.free.cleanup();
    this.asks.cleanup();
    this.inMatch.cleanup();
  }
}

const forgetOldest = (all: Map<string, unknown>) => {
  if (all.size > MAX_KNOWN) all.delete(all.keys().next().value!);
};
