import { applyHomography, BOARD, boardView, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { polar } from "@knurl/rules";
import { inPicture, type FrameSize } from "./cameraPicture";

/** What would make the camera see the board better. */
export type SpotHint = "cut-off" | "far" | "steep";

/** The room around the double ring in the picture on the page, as a part of its side. Below 0 the ring sticks out. */
export const CUT_OFF = { below: -0.02, until: 0 };

/** The double ring's longest side as a part of the picture. Smaller, and the model starts to lose it. */
export const TOO_FAR = { below: 0.35, until: 0.38 };
/** How round the board looks: 1 from the front. About 45 and 42 degrees. A judgement, not a measured limit. */
export const TOO_STEEP = { below: 0.7, until: 0.74 };
export const HINT_AFTER_MS = 2000;
export const NO_HINT_AFTER_MS = 1000;

/** Goes on after a while below its limit, and off after a while at or above a slightly higher one. */
class Limit {
  on = false;
  private since: number | null = null;

  constructor(private readonly limit: { below: number; until: number }) {}

  next(value: number, at: number): void {
    const other = this.on ? value >= this.limit.until : value < this.limit.below;
    if (!other) {
      this.since = null;
      return;
    }
    this.since ??= at;
    if (at - this.since < (this.on ? NO_HINT_AFTER_MS : HINT_AFTER_MS)) return;
    this.on = !this.on;
    this.since = null;
  }
}

const RING = Array.from({ length: 72 }, (_, i) => polar(5 * i, BOARD.doubleOuter));
/** The numbers don't count: a phone that is close sees the darts well. */
function roomAround(points: Point[], frame: FrameSize): number {
  const h = homography(CALIBRATION_MM, points)!;
  return Math.min(
    ...RING.flatMap((p) => {
      const { x, y } = inPicture(applyHomography(h, p), frame);
      return [x, y, 1 - x, 1 - y];
    }),
  );
}

/**
 * Which hint to show, if any. Cut off goes first: moving closer would push the board further out of the picture. Then too
 * far away: a small board is the main reason to lose it.
 */
export class SpotHints {
  private cutOff = new Limit(CUT_OFF);
  private far = new Limit(TOO_FAR);
  private steep = new Limit(TOO_STEEP);
  private hint: SpotHint | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): SpotHint | null => this.hint;

  seen(points: Point[], frame: FrameSize, at: number): void {
    const view = boardView(points, frame.width, frame.height);
    if (!view) return;
    this.cutOff.next(roomAround(points, frame), at);
    this.far.next(view.fill, at);
    this.steep.next(view.oval, at);
    this.show(this.cutOff.on ? "cut-off" : this.far.on ? "far" : this.steep.on ? "steep" : null);
  }

  /** No hint, and start counting again. */
  restart(): void {
    this.cutOff = new Limit(CUT_OFF);
    this.far = new Limit(TOO_FAR);
    this.steep = new Limit(TOO_STEEP);
    this.show(null);
  }

  private show(hint: SpotHint | null): void {
    if (hint === this.hint) return;
    this.hint = hint;
    for (const listener of this.listeners) listener();
  }
}
