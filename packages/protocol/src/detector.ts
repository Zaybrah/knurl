/**
 * The Detector plug-in interface and helpers. Browser-oriented, so it is a separate entry point:
 * import from "@knurl/protocol/detector".
 */
import { TurnTracker, type TurnTrackerOptions } from "./turn-tracker";
import type { BoardFrameDetector, DetectedDart, Detector, DetectorContext } from "./detector-types";

export * from "./detector-types";
export { TurnTracker, type TurnTrackerOptions } from "./turn-tracker";

export interface ManualDetector extends Detector {
  /** Report a dart the player tapped on the board. */
  tap(dart: DetectedDart): void;
  /** Report that the darts were taken out. */
  takeout(): void;
}

/** Manual scoring as a detector: the UI calls tap() and takeout(). */
export function manualDetector(): ManualDetector {
  let ctx: DetectorContext | null = null;
  return {
    id: "manual",
    label: "Tap the board",
    needsCamera: false,
    start(c) {
      ctx = c;
      c.emit({ type: "status", status: "ready" });
      return Promise.resolve();
    },
    stop() {
      ctx = null;
      return Promise.resolve();
    },
    tap(dart) {
      ctx?.emit({ type: "dart", dart });
    },
    takeout() {
      ctx?.emit({ type: "takeout" });
    },
  };
}

/** The parts of HTMLVideoElement the frame loop uses. */
export interface VideoLike {
  requestVideoFrameCallback?(cb: () => void): number;
  cancelVideoFrameCallback?(handle: number): void;
}

export interface FrameDetectorOptions<Frame extends VideoLike> extends TurnTrackerOptions {
  id: string;
  label: string;
  detector: BoardFrameDetector<Frame>;
  /** Upper bound on frames analysed per second. Default 10. */
  maxFps?: number;
  /** Clock and timer, replaceable in tests. */
  now?: () => number;
}

/**
 * Wraps a frame-level model as a Detector: runs it on camera frames (never two at once, at most
 * maxFps) and turns the results into dart and takeout events with a TurnTracker.
 */
export function fromFrameDetector<Frame extends VideoLike>(o: FrameDetectorOptions<Frame>): Detector<Frame> {
  const now = o.now ?? (() => performance.now());
  const minGap = 1000 / (o.maxFps ?? 10);
  let stopLoop: (() => void) | null = null;
  return {
    id: o.id,
    label: o.label,
    needsCamera: true,
    start(ctx) {
      const video = ctx.video;
      if (!video) return Promise.reject(new Error(`${o.label} needs the camera`));
      const tracker = new TurnTracker(o);
      let last = -Infinity;
      let running = true;
      let handle: number | undefined;
      const schedule = () => {
        if (!running) return;
        handle = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(tick) : setTimeout(tick, minGap);
      };
      const tick = () => {
        if (!running) return;
        if (now() - last < minGap) return schedule();
        last = now();
        o.detector
          .detect(video)
          .then((frame) => {
            if (running) for (const e of tracker.update(frame)) ctx.emit(e);
          })
          .catch((err: unknown) => ctx.emit({ type: "status", status: "error", message: String(err) }))
          .finally(schedule);
      };
      stopLoop = () => {
        running = false;
        if (typeof handle === "number" && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(handle);
        else clearTimeout(handle);
      };
      ctx.signal.addEventListener("abort", () => stopLoop?.(), { once: true });
      ctx.emit({ type: "status", status: "starting" });
      schedule();
      return Promise.resolve();
    },
    stop() {
      stopLoop?.();
      stopLoop = null;
      return Promise.resolve();
    },
  };
}
