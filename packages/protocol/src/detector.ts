/**
 * The Detector plug-in interface and helpers. Browser-oriented, so it is a separate entry point:
 * import from "@knurl/protocol/detector".
 */
import { TurnTracker, type TurnTrackerOptions } from "./turn-tracker";
import type { BoardFrameDetector, DetectedDart, Detector, DetectorContext, DetectorEvent } from "./detector-types";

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
  /** Clock, replaceable in tests. */
  now?: () => number;
}

// Timers exist in browsers and Node alike; typed narrowly so this package needs no DOM lib.
const timers = globalThis as unknown as {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  performance?: { now(): number };
};

/**
 * Wraps a frame-level model as a Detector: runs it on camera frames (never two at once, at most
 * maxFps) and turns the results into dart and takeout events with a TurnTracker. Starting again
 * stops the previous loop; nothing is emitted after stop() or after the signal aborts.
 */
export function fromFrameDetector<Frame extends VideoLike>(o: FrameDetectorOptions<Frame>): Detector<Frame> {
  const now = o.now ?? (() => timers.performance?.now() ?? Date.now());
  const minGap = 1000 / (o.maxFps ?? 10);
  let stopCurrent: (() => void) | null = null;
  return {
    id: o.id,
    label: o.label,
    needsCamera: true,
    start(ctx) {
      const video = ctx.video;
      if (!video) return Promise.reject(new Error(`${o.label} needs the camera`));
      stopCurrent?.();
      if (ctx.signal.aborted) return Promise.resolve();

      const tracker = new TurnTracker(o);
      let last = -Infinity;
      let running = true;
      let failing = false;
      let frameHandle: number | undefined;
      let timerHandle: unknown;
      const emit = (e: DetectorEvent) => {
        if (running) ctx.emit(e);
      };
      const teardown = () => {
        if (!running) return;
        running = false;
        if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
        timers.clearTimeout(timerHandle);
        ctx.signal.removeEventListener("abort", teardown);
        if (stopCurrent === teardown) stopCurrent = null;
      };
      const schedule = () => {
        if (!running) return;
        if (video.requestVideoFrameCallback) frameHandle = video.requestVideoFrameCallback(tick);
        else timerHandle = timers.setTimeout(tick, minGap);
      };
      const tick = () => {
        if (!running) return;
        if (now() - last < minGap) return schedule();
        last = now();
        // A failed frame, or a host emit callback that throws, reports an error and keeps the loop going.
        const fail = (err: unknown) => {
          if (!running) return;
          if (!failing) {
            failing = true;
            try {
              emit({ type: "status", status: "error", message: String(err) });
            } catch {
              // The host's emit is what failed; nothing more to report to it.
            }
          }
          schedule();
        };
        o.detector
          .detect(video)
          .then((frame) => {
            if (!running) return;
            const events = tracker.update(frame);
            if (failing) {
              failing = false;
              // The tracker only reports status changes, so restore the status the error replaced.
              if (!events.some((e) => e.type === "status")) {
                emit({ type: "status", status: frame.boardFound ? "ready" : "no-board" });
              }
            }
            events.forEach(emit);
            schedule();
          })
          .catch(fail);
      };
      stopCurrent = teardown;
      ctx.signal.addEventListener("abort", teardown);
      emit({ type: "status", status: "starting" });
      schedule();
      return Promise.resolve();
    },
    stop() {
      stopCurrent?.();
      return Promise.resolve();
    },
  };
}
