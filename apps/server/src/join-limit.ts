const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface JoinLimitOptions {
  /** Rooms that don't exist one address may try to join per minute. */
  unknownPerMinute?: number;
  /** Wrong keys of a board that one address may try per minute. */
  wrongKeysPerMinute?: number;
  /** The most pairs of address and room that are remembered. */
  maxKnown?: number;
  now?: () => number;
}

/**
 * Keeps strangers from finding rooms by trying codes. Only a room that doesn't exist counts, so phones that keep
 * reconnecting to theirs never reach the limit. Above it an address joins no room at all, because an answer that is
 * different for a right code is what someone who guesses is looking for. Rooms it was in lately stay open to it.
 */
export class JoinLimit {
  private readonly unknownPerMinute: number;
  private readonly wrongKeysPerMinute: number;
  private readonly maxKnown: number;
  private readonly now: () => number;
  /** By address, in fixed one-minute windows. */
  private readonly unknown = new Map<string, { count: number; since: number }>();
  private readonly wrongKeys = new Map<string, { count: number; since: number }>();
  /** When an address was last in a room, the longest ago first. */
  private readonly known = new Map<string, number>();

  constructor(o: JoinLimitOptions = {}) {
    this.unknownPerMinute = o.unknownPerMinute ?? 120;
    this.wrongKeysPerMinute = o.wrongKeysPerMinute ?? 20;
    this.maxKnown = o.maxKnown ?? 10_000;
    this.now = o.now ?? Date.now;
  }

  /** What one connection asks and tells about the rooms it wants to join. */
  for(address: string) {
    const key = (room: string) => `${address} ${room}`;
    const isWithin = (tries: typeof this.unknown, perMinute: number) => {
      const w = tries.get(address);
      return !w || this.now() - w.since >= MINUTE || w.count < perMinute;
    };
    const add = (tries: typeof this.unknown) => {
      const w = tries.get(address);
      if (w && this.now() - w.since < MINUTE) w.count++;
      else tries.set(address, { count: 1, since: this.now() });
    };
    return {
      allows: (room: string): boolean => {
        const at = this.known.get(key(room));
        if (at !== undefined && this.now() - at < DAY) return true;
        return isWithin(this.unknown, this.unknownPerMinute);
      },
      noSuchRoom: (): void => add(this.unknown),
      /** Whether it may try another wrong one. A right key always works: nobody can guess one of 256 random bits. */
      allowsKey: (): boolean => isWithin(this.wrongKeys, this.wrongKeysPerMinute),
      wrongKey: (): void => add(this.wrongKeys),
      /** It is in the room, or just left it. */
      wasIn: (room: string): void => {
        this.known.delete(key(room));
        this.known.set(key(room), this.now());
        if (this.known.size > this.maxKnown) this.known.delete(this.known.keys().next().value!);
      },
    };
  }

  /** Forgets what no longer matters. */
  cleanup(): void {
    const t = this.now();
    for (const tries of [this.unknown, this.wrongKeys])
      for (const [address, w] of tries) if (t - w.since >= MINUTE) tries.delete(address);
    for (const [key, at] of this.known) if (t - at >= DAY) this.known.delete(key);
  }
}

export type JoinGate = ReturnType<JoinLimit["for"]>;
