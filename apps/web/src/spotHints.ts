import { applyHomography, BOARD, boardView, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { polar } from "@knurl/rules";
import { inPicture, type FrameSize } from "./cameraPicture";
import type { Light } from "./light";

/** What would make the camera see the board better. */
export type SpotHint = "cut-off" | "far" | "steep";
/** How the phone stands, for each of them. `glare`: a lamp or a window shines into the lens. */
export type Spot = Readonly<Record<SpotHint | "glare", "good" | "better" | "unknown">>;
const UNKNOWN: Spot = { "cut-off": "unknown", far: "unknown", steep: "unknown", glare: "unknown" };

/** The room around the double ring in the picture on the page, as a part of its side. Below 0 the ring sticks out. */
export const CUT_OFF = { below: -0.02, until: 0 };

/** The double ring's longest side as a part of the picture. Smaller, and the model starts to lose it. */
export const TOO_FAR = { below: 0.35, until: 0.38 };
/** How round the board looks: 1 from the front. About 45 and 42 degrees. A judgement, not a measured limit. */
export const TOO_STEEP = { below: 0.7, until: 0.74 };
/**
 * How much darker the dark segments are than the light ones, as a part of those. Light in the lens makes the whole picture
 * pale. Measured on imitated light, with 0.4% of 1,800 good pictures below it; real phones still have to confirm it. It is
 * good again from a little higher, a judgement.
 */
export const GLARE = { below: 0.4, until: 0.45 };
/**
 * What is black isn't brighter than this, from 0 to 255. Light in the lens makes all of the picture pale, also the black
 * between the numbers. A board with blue or grey segments has that black still, so it isn't told of a lamp.
 */
const PALE_ABOVE = 100;
export const HINT_AFTER_MS = 2000;
export const NO_HINT_AFTER_MS = 1000;
/** Light is only measured about once a second, and moving a lamp or a curtain takes a moment. */
export const NO_GLARE_AFTER_MS = 3000;

/** Can be better after a while below its limit, and good after a while at or above a slightly higher one. */
class Limit {
  is: Spot[keyof Spot] = "unknown";
  private towards: "good" | "better" = "good";
  private since: number | null = null;

  constructor(
    private readonly limit: { below: number; until: number },
    private readonly goodAfter = NO_HINT_AFTER_MS,
  ) {}

  next(value: number, at: number): void {
    const says = value < (this.is === "better" ? this.limit.until : this.limit.below) ? "better" : "good";
    if (says !== this.towards) this.since = null;
    this.towards = says;
    if (says === this.is) return;
    this.since ??= at;
    if (at - this.since >= (says === "good" ? this.goodAfter : HINT_AFTER_MS)) this.is = says;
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

const ORDER = ["cut-off", "far", "steep"] as const;

/**
 * Which hint to show, if any. Cut off goes first: moving closer would push the board further out of the picture. Then too
 * far away: a small board is the main reason to lose it.
 */
export class SpotHints {
  private cutOff = new Limit(CUT_OFF);
  private far = new Limit(TOO_FAR);
  private steep = new Limit(TOO_STEEP);
  private glare = new Limit(GLARE, NO_GLARE_AFTER_MS);
  private hint: SpotHint | null = null;
  private all = UNKNOWN;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** Also during a game. Without `glare`, which is only a tip for before one. */
  readonly current = (): SpotHint | null => this.hint;
  /** Every point, also those that are good. */
  readonly spot = (): Spot => this.all;

  seen(points: Point[], frame: FrameSize, at: number): void {
    const view = boardView(points, frame.width, frame.height);
    if (!view) return;
    this.cutOff.next(roomAround(points, frame), at);
    this.far.next(view.fill, at);
    this.steep.next(view.oval, at);
    this.show();
  }

  /** The light on the board, measured now and then. */
  lit({ light, dark, black }: Light, at: number): void {
    const isPale = dark > PALE_ABOVE && black !== null && black > PALE_ABOVE;
    this.glare.next(isPale ? 1 - dark / light : 1, at);
    this.show();
  }

  /** No hint, and start counting again. */
  restart(): void {
    this.cutOff = new Limit(CUT_OFF);
    this.far = new Limit(TOO_FAR);
    this.steep = new Limit(TOO_STEEP);
    this.glare = new Limit(GLARE, NO_GLARE_AFTER_MS);
    this.show();
  }

  private show(): void {
    const spot = { "cut-off": this.cutOff.is, far: this.far.is, steep: this.steep.is, glare: this.glare.is };
    if (([...ORDER, "glare"] as const).every((point) => spot[point] === this.all[point])) return;
    this.all = spot;
    this.hint = ORDER.find((point) => spot[point] === "better") ?? null;
    for (const listener of this.listeners) listener();
  }
}
