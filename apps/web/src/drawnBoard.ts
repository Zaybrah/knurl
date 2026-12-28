import type { Point } from "@knurl/detector-onnx";
import type { DetectedDart, DetectorEvent } from "@knurl/protocol/detector";
import { boardShift } from "./boardShift";
import type { FrameSize } from "./cameraPicture";
import type { Light } from "./light";
import { SpotHints } from "./spotHints";

/** Results in a row with a board before the lines show. */
const SHOW_AFTER = 2;
/** Without a board for this long, and at least this many results in a row, the lines go. */
const HIDE_AFTER_MS = 500;
const HIDE_AFTER = 2;
/** Within this distance on the board the lines move calmly; further away the phone or the board has moved. */
const NEAR_MM = 10;
const CALM_MS = 400;
/** A point further away once is a mistake; this many times in a row it is a new place. */
const JUMP_AFTER = 2;
/** Two cameras can measure one dart so far apart. */
const SAME_DART_MM = 15;
/** Smaller moves aren't drawn, in pixels on the screen. */
const SMALLEST_MOVE_PX = 0.5;

export interface Lines {
  /** The four calibration points in the camera's frame, in its pixels. */
  points: Point[];
  frame: FrameSize;
  /** False while they fade out. */
  visible: boolean;
  /** Goes up each time they come back, so they appear in the new place and never slide there. */
  nth: number;
}

export interface Drawing {
  lines: Lines | null;
  /** The darts this phone counted, on the board in mm. */
  darts: Point[];
}

/** What the model found in one picture. */
export interface Seen {
  boardFound: boolean;
  calibration: Point[];
}

/**
 * The drawing only helps people to aim: it comes after the scoring, and an error in it goes to `failed` but stops
 * nothing. `last`: what comes even after that, and keeps its own errors.
 */
export const drawingLast =
  <T extends unknown[]>(
    first: (...args: T) => void,
    drawing: (...args: T) => void,
    failed: (e: unknown) => void,
    last?: (...args: T) => void,
  ) =>
  (...args: T): void => {
    first(...args);
    try {
      drawing(...args);
    } catch (e) {
      failed(e);
    }
    last?.(...args);
  };

/**
 * Where the lines go that show on the camera's picture how the model sees the board. The points are smoothed for the
 * drawing only: scoring uses the model's own.
 */
export class DrawnBoard {
  readonly hints = new SpotHints();
  private drawing: Drawing = { lines: null, darts: [] };
  private readonly listeners = new Set<() => void>();
  private frame: FrameSize = { width: 0, height: 0 };
  /** The smoothed points while the lines show, more exact than what is drawn. */
  private points: Point[] | null = null;
  private pointsAt = 0;
  private found = 0;
  private missed = 0;
  private missedSince = 0;
  private far = 0;
  private nth = 0;
  /** Something went wrong: no lines until the detector starts again, or they would blink. */
  private broken = false;
  /** The rings of a visit that a person ended, for when that is undone. */
  private taken: Drawing["darts"] | null = null;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): Drawing => this.drawing;

  /** `scale`: pixels on the screen for one in the frame. `at`: when, in ms. */
  seen({ boardFound, calibration }: Seen, frame: FrameSize, scale: number, at = performance.now()): void {
    if (this.broken) return;
    if (frame.width !== this.frame.width || frame.height !== this.frame.height) this.remove();
    this.frame = frame;
    if (!boardFound) return this.miss(at);
    this.missed = 0;
    const seen = calibration.map(({ x, y }) => ({ x, y }));
    if (!this.points) {
      if (++this.found < SHOW_AFTER) return;
      this.nth++;
      this.move(seen, at);
      this.draw();
    } else if (boardShift(seen, this.points) <= NEAR_MM) {
      this.far = 0;
      const part = 1 - Math.exp(-(at - this.pointsAt) / CALM_MS);
      this.move(
        this.points.map((p, i) => ({ x: p.x + part * (seen[i]!.x - p.x), y: p.y + part * (seen[i]!.y - p.y) })),
        at,
      );
      const drawn = this.drawing.lines!.points;
      if (this.points.some((p, i) => Math.hypot(p.x - drawn[i]!.x, p.y - drawn[i]!.y) * scale >= SMALLEST_MOVE_PX))
        this.draw();
    } else if (++this.far >= JUMP_AFTER) {
      this.move(seen, at);
      this.draw();
    }
  }

  lit(light: Light, at = performance.now()): void {
    if (!this.broken) this.hints.lit(light, at);
  }

  /** A person ended the visit: the rings go, because these darts are not counted any more. */
  visitOver(): void {
    this.taken ??= this.drawing.darts;
    this.update({ darts: [] });
  }

  visitBack(): void {
    if (this.taken) this.update({ darts: this.taken });
    this.taken = null;
  }

  /** A person says that this was never a dart. */
  noDart({ x, y }: DetectedDart): void {
    if (x === undefined || y === undefined) return;
    const { darts } = this.drawing;
    const away = darts.map((d) => Math.hypot(d.x - x, d.y - y));
    const nearest = Math.min(...away);
    if (nearest <= SAME_DART_MM) this.update({ darts: darts.filter((_, i) => i !== away.indexOf(nearest)) });
  }

  /** The detector's own events: the darts it counted, and when it can't be trusted to see. */
  event(e: DetectorEvent): void {
    // The rings stay: these darts still count.
    if (e.type === "unsure" || e.type === "aside") return;
    if (e.type !== "status" || e.status === "starting") this.taken = null;
    if (e.type === "dart") {
      const { x, y } = e.dart;
      if (x !== undefined && y !== undefined) this.update({ darts: [...this.drawing.darts, { x, y }] });
    } else if (e.type === "takeout") {
      this.update({ darts: [] });
    } else if (e.status !== "ready" && e.status !== "no-board") {
      this.remove();
      if (e.status === "starting") {
        this.broken = false;
        this.update({ darts: [] });
      }
    }
  }

  /** Without lines or a hint, rather than with ones that are no longer right. */
  takeAway(): void {
    this.broken = true;
    this.remove();
    this.hints.restart();
  }

  private move(points: Point[], at: number): void {
    this.points = points;
    this.pointsAt = at;
    this.far = 0;
    this.hints.seen(points, this.frame, at);
  }

  private draw(): void {
    this.update({ lines: { points: this.points!, frame: this.frame, visible: true, nth: this.nth } });
  }

  private miss(at: number): void {
    this.found = 0;
    if (this.missed++ === 0) this.missedSince = at;
    if (!this.points || this.missed < HIDE_AFTER || at - this.missedSince < HIDE_AFTER_MS) return;
    this.points = null;
    this.far = 0;
    this.update({ lines: { ...this.drawing.lines!, visible: false } });
  }

  /** At once, and start again. */
  private remove(): void {
    this.points = null;
    this.found = this.missed = this.far = 0;
    if (this.drawing.lines) this.update({ lines: null });
  }

  private update(next: Partial<Drawing>): void {
    this.drawing = { ...this.drawing, ...next };
    for (const listener of this.listeners) listener();
  }
}
