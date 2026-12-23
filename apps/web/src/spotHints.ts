import { BOARD, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import type { FrameSize } from "./cameraPicture";

/** What would make the camera see the board better. */
export type SpotHint = "far" | "steep";

/** The double ring's longest side as a part of the picture. Smaller, and the model starts to lose it. */
export const TOO_FAR = { below: 0.35, until: 0.38 };
/** How round the board looks: 1 from the front. About 45 and 42 degrees. A judgement, not a measured limit. */
export const TOO_STEEP = { below: 0.7, until: 0.74 };
export const HINT_AFTER_MS = 2000;
export const NO_HINT_AFTER_MS = 1000;

/** How large and how round the board is around the bull, from the four calibration points. */
export function boardShape(points: Point[], frame: FrameSize): { size: number; oval: number } | null {
  const h = homography(CALIBRATION_MM, points);
  if (!h) return null;
  // The derivative at the bull, where the board is at 0, 0: pixels per mm in each direction.
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [number, number, number, number, number, number, number, number];
  const [a, b, c, d] = [h0 - h2 * h6, h1 - h2 * h7, h3 - h5 * h6, h4 - h5 * h7];
  // Its singular values: the longest and the shortest pixels per mm.
  const [p, q] = [Math.hypot(a + d, b - c) / 2, Math.hypot(a - d, b + c) / 2];
  return {
    size: ((p + q) * 2 * BOARD.doubleOuter) / Math.min(frame.width, frame.height),
    oval: Math.abs(p - q) / (p + q),
  };
}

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

/** Which hint to show, if any. Too far away goes first: a small board is the main reason to lose it. */
export class SpotHints {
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
    const shape = boardShape(points, frame);
    if (!shape) return;
    this.far.next(shape.size, at);
    this.steep.next(shape.oval, at);
    this.show(this.far.on ? "far" : this.steep.on ? "steep" : null);
  }

  /** No hint, and start counting again. */
  restart(): void {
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
