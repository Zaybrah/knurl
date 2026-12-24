const MINUTE = 60_000;

/** At most so many a minute for each key, in fixed one-minute windows. */
export class MinuteLimit {
  private readonly windows = new Map<string, { count: number; since: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts this one, and says whether it is still within the limit. */
  allows(key: string): boolean {
    const t = this.now();
    const w = this.windows.get(key);
    if (w && t - w.since < MINUTE) return ++w.count <= this.perMinute;
    this.windows.set(key, { count: 1, since: t });
    return true;
  }

  /** Forgets what no longer matters. */
  cleanup(): void {
    const t = this.now();
    for (const [key, w] of this.windows) if (t - w.since >= MINUTE) this.windows.delete(key);
  }
}
