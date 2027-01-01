import { NEEDS } from "../cameraTest";

/** Below this many pixels of the double ring's shortest side a picture can't be used for a test. */
export const ENOUGH = 400;
/** From here it takes about half the distance to get to 500, and above it a third less. */
const HALF = 335;
/**
 * How much closer the phone should stand. "fine": it's large enough. "bit": closer is better, and here works too. "third" and
 * "half": so much closer, because many darts can't be seen exactly enough from here.
 */
export type Closer = "fine" | "bit" | "third" | "half";
const closerFor = (ring: number): Closer =>
  ring >= NEEDS.turn ? "fine" : ring >= ENOUGH ? "bit" : ring >= HALF ? "third" : "half";

/** As the hints on the camera page do. Also how long the board has to be in view before this knows anything. */
const ASKS_AFTER_MS = 2000;
const CHANGES_AFTER_MS = 1000;

/** What the page says about the distance. It only changes when it has been something else for a while: people move the phone. */
export class Distance {
  /** The last that it knew. Null: nothing yet. */
  is: Closer | null = null;
  /** The board has been in view for long enough to say something about now. */
  isKnown = false;
  private seenSince: number | null = null;
  private otherSince: number | null = null;

  /** `ring`: the shortest side of the double ring, in the camera's pixels. */
  seen(ring: number, at: number): void {
    const next = closerFor(ring);
    this.seenSince ??= at;
    if (!this.isKnown) {
      if (at - this.seenSince < ASKS_AFTER_MS) return;
      this.isKnown = true;
      this.is = next;
    }
    if (next === this.is) {
      this.otherSince = null;
      return;
    }
    this.otherSince ??= at;
    if (at - this.otherSince < (this.is === "fine" ? ASKS_AFTER_MS : CHANGES_AFTER_MS)) return;
    this.is = next;
    this.otherSince = null;
  }

  /** The board isn't in view. */
  lost(): void {
    this.isKnown = false;
    this.seenSince = this.otherSince = null;
  }
}
