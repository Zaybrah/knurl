/** `empty`: the board is. `gone` and `slow`: the computer. `often`: that happened too often in this game. `over`: the game is. */
export type WhyWho = "empty" | "gone" | "slow" | "often" | "over" | "off";
export type Who = "phone" | "computer";

/** So many late answers in a row, and the computer is gone. One is only a look that the phone does itself. */
export const MOST_LATE = 2;
/** Fewer looks than this a second, for so long: then the camera misses darts. */
export const SLOW = { looks: 5, forMs: 5000 };
/** So often it may drop out in one game. */
export const MOST_DROPS = 3;
/** So often the phone looks itself, so that its own model stays ready. */
export const OWN_LOOK_MS = 30_000;
/** Longer between two answers, and the camera stood still. That says nothing about the computer. */
const PAUSE_MS = 1000;

/**
 * Who looks at the next picture of a phone that said yes to a computer. To the phone it goes at any moment, and to the
 * computer only with an empty board: so it changes at most once in a turn, and no dart is looked at by one and then the
 * other while it still has to be counted.
 */
export class WhoLooks {
  by: Who = "phone";
  why: WhyWho = "over";
  private game: string | null = null;
  private lates = 0;
  private drops = 0;
  private ownAt = 0;
  private since = 0;
  private answers: number[] = [];

  constructor(private readonly changed: (by: Who, why: WhyWho) => void = () => undefined) {}

  /**
   * `game`: the one that is on. `isReady`: the computer is there. `isInTime`: since it dropped out it has answered something in
   * time. `isEmpty`: the last few looks saw an empty board.
   */
  next(
    {
      game,
      isReady,
      isInTime,
      isEmpty,
    }: { game: string | null; isReady: boolean; isInTime: boolean; isEmpty: boolean },
    now: number,
  ): Who {
    if (game !== this.game) {
      this.game = game;
      this.drops = 0;
      this.to("phone", "over");
    }
    if (game === null) return "phone";
    if (this.by === "computer" && !isReady) this.drop("gone");
    if (this.by === "phone") {
      if (!isReady || !isInTime || !isEmpty || this.drops >= MOST_DROPS) return "phone";
      [this.lates, this.answers, this.since, this.ownAt] = [0, [], now, now];
      this.to("computer", "empty");
    } else if (isEmpty && now - this.ownAt >= OWN_LOOK_MS) {
      this.ownAt = now;
      return "phone";
    }
    return "computer";
  }

  answered(now: number): void {
    if (this.by !== "computer") return;
    this.lates = 0;
    if (now - (this.answers.at(-1) ?? this.since) > PAUSE_MS) [this.answers, this.since] = [[], now];
    this.answers = [...this.answers.filter((at) => now - at < SLOW.forMs), now];
    const isSlow = this.answers.length < (SLOW.looks * SLOW.forMs) / 1000;
    if (now - this.since >= SLOW.forMs && isSlow) this.drop("slow");
  }
  late(): void {
    if (this.by === "computer" && ++this.lates >= MOST_LATE) this.drop("gone");
  }
  /** Somebody turned it off, here or there. What they choose after that begins anew. */
  off(): void {
    this.drops = 0;
    this.to("phone", "off");
  }

  private drop(why: "gone" | "slow"): void {
    this.to("phone", ++this.drops >= MOST_DROPS ? "often" : why);
  }
  private to(by: Who, why: WhyWho): void {
    const isNew = by !== this.by;
    this.by = by;
    this.why = why;
    if (isNew) this.changed(by, why);
  }
}
