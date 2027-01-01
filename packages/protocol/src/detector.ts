/**
 * The Detector plug-in interface and helpers. Browser-oriented, so it is a separate entry point:
 * import from "@knurl/protocol/detector".
 */
import { Together, type LeftOut } from "./together";
import { TurnTracker, type TurnTrackerOptions } from "./turn-tracker";
import type { BoardFrameDetector, DetectedDart, Detector, DetectorContext, DetectorEvent } from "./detector-types";

export * from "./detector-types";
export { IN_LINE } from "./in-line";
export { Together, type LeftOut } from "./together";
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
  getVideoPlaybackQuality?(): { totalVideoFrames: number };
  readonly paused?: boolean;
  readonly currentTime?: number;
}

/** Browsers can hold back frame callbacks for a video that isn't on screen: then look for a new frame this often. */
const FRAME_WAIT_MS = 300;
/** Without a new frame for this long, the detector says it is paused. */
const PAUSED_AFTER_MS = 3000;

export interface FrameDetectorOptions<Frame extends VideoLike> extends TurnTrackerOptions {
  id: string;
  label: string;
  detector: BoardFrameDetector<Frame>;
  /** Upper bound on frames analysed per second. Default 10. */
  maxFps?: number;
  /**
   * Whether the picture differs from the one at the last call. Only asked when frame callbacks stay away and the
   * browser doesn't count frames, so that one frozen picture can't confirm a dart.
   */
  hasNewPicture?: (video: Frame) => boolean;
  /** Hears which tips don't count because another one came into view with them, and which of those do after all. */
  onLeftOut?: (change: LeftOut) => void;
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
 * stops the previous loop; nothing is emitted after stop() or after the signal aborts. A frozen picture is not
 * looked at again, and after a few seconds the status is "paused" until a new frame comes in.
 */
export function fromFrameDetector<Frame extends VideoLike>(o: FrameDetectorOptions<Frame>): Detector<Frame> {
  const now = o.now ?? (() => timers.performance?.now() ?? Date.now());
  const minGap = 1000 / (o.maxFps ?? 10);
  let stopCurrent: (() => void) | null = null;
  let current: TurnTracker | null = null;
  let together = new Together();
  let most = o.maxDartsPerTurn;
  const newTracker = () => new TurnTracker({ ...o, ...(most !== undefined && { maxDartsPerTurn: most }) });
  /**
   * How often someone ended the visit since the last picture with the board in it. A dart can land just before that and
   * only be in the first picture after it. The darts can't be out and a new one thrown by then.
   */
  let ended = 0;
  let endedEarly = false;
  return {
    id: o.id,
    label: o.label,
    needsCamera: true,
    start(ctx) {
      const video = ctx.video;
      if (!video) return Promise.reject(new Error(`${o.label} needs the camera`));
      stopCurrent?.();
      if (ctx.signal.aborted) return Promise.resolve();

      let tracker = (current = newTracker());
      together = new Together();
      ended = 0;
      let last = -Infinity;
      let lastDone = now();
      let running = true;
      /** The status now is "error" or "paused", which the tracker doesn't know about. */
      let replaced: "error" | "paused" | null = null;
      let frameHandle: number | undefined;
      let timerHandle: unknown;
      let watchHandle: unknown;
      /** The video's frame count and time at the last pass. */
      let seen: number | undefined;
      let seenTime: number | undefined;
      const emit = (e: DetectorEvent) => {
        if (running) ctx.emit(e);
      };
      const teardown = () => {
        if (!running) return;
        running = false;
        if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
        timers.clearTimeout(timerHandle);
        timers.clearTimeout(watchHandle);
        ctx.signal.removeEventListener("abort", teardown);
        if (stopCurrent === teardown) stopCurrent = null;
        o.detector.release?.();
      };
      // 0 or absent: this browser doesn't count them.
      const frameCount = () => video.getVideoPlaybackQuality?.().totalVideoFrames || undefined;
      const hasNewFrame = () => {
        const count = frameCount();
        if (count !== undefined) return count !== seen;
        if (video.paused || (video.currentTime !== undefined && video.currentTime === seenTime)) return false;
        return o.hasNewPicture?.(video) ?? true;
      };
      /** One pass at the next frame: at its callback, or when a timer finds one first. */
      const schedule = () => {
        if (!running) return;
        const next = (isNew: boolean) => {
          if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
          timers.clearTimeout(timerHandle);
          if (isNew) tick();
          else schedule();
        };
        frameHandle = video.requestVideoFrameCallback?.(() => next(true));
        timerHandle = timers.setTimeout(() => next(hasNewFrame()), frameHandle === undefined ? minGap : FRAME_WAIT_MS);
      };
      const watch = () => {
        if (!replaced && now() - lastDone > PAUSED_AFTER_MS) {
          replaced = "paused";
          try {
            emit({ type: "status", status: "paused" });
          } catch {
            // The host's emit failed; the next frame reports that.
          }
        }
        if (running) watchHandle = timers.setTimeout(watch, PAUSED_AFTER_MS / 6);
      };
      const tick = () => {
        if (!running) return;
        if (now() - last < minGap) return schedule();
        last = now();
        seen = frameCount();
        seenTime = video.currentTime;
        // A failed frame, or a host emit callback that throws, reports an error and keeps the loop going.
        const fail = (err: unknown) => {
          if (!running) return;
          if (replaced !== "error") {
            replaced = "error";
            try {
              emit({ type: "status", status: "error", message: String(err) });
            } catch {
              // The host's emit is what failed; nothing more to report to it.
            }
          }
          schedule();
        };
        const endedBefore = ended;
        o.detector
          .detect(
            video,
            () => !running,
            () => void (lastDone = now()),
          )
          .then((frame) => {
            if (!running) return;
            lastDone = now();
            if (!frame) {
              // It looks again, and the darts that the tracker has are still there.
              if (replaced) emit({ type: "status", status: tracker.hasSeen ? "ready" : "starting" });
              replaced = null;
              return schedule();
            }
            if (frame.after === "again") {
              tracker = current = newTracker();
              together = new Together();
              ended = 0;
              replaced = null;
              emit({ type: "status", status: "starting", again: true });
            }
            if (frame.moved) tracker.moved();
            const seen = together.look(frame, last);
            const events = tracker.update(seen.frame, last);
            const stay = together.heard(events);
            if (stay.length > 0) tracker.wasThere(false, stay);
            if (frame.after === "gap") tracker.newIsOld();
            // What is in this picture was there before, also when nobody had seen it yet.
            if (ended > 0) tracker.wasThere(endedEarly);
            if (endedBefore === ended && frame.boardFound) ended = 0;
            if (replaced) {
              replaced = null;
              // The tracker only reports status changes, so restore the status that was replaced.
              if (!events.some((e) => e.type === "status")) {
                emit({ type: "status", status: frame.boardFound ? "ready" : "no-board" });
              }
            }
            for (const change of seen.changes) o.onLeftOut?.(change);
            events.forEach(emit);
            schedule();
          })
          .catch(fail);
      };
      stopCurrent = teardown;
      ctx.signal.addEventListener("abort", teardown);
      emit({ type: "status", status: "starting" });
      schedule();
      if (running) watch();
      return Promise.resolve();
    },
    stop() {
      stopCurrent?.();
      return Promise.resolve();
    },
    visitOver: (early = false, landing = false) => {
      current?.visitOver(early, landing);
      together.visitOver();
      // What only the next picture shows is of the next visit too.
      if (landing) return;
      // Without a picture since the end before, what the next one shows can be from before that.
      endedEarly = early && (ended === 0 || endedEarly);
      ended++;
    },
    visitBack: () => {
      current?.visitBack();
      ended = 0;
    },
    roomFor: (darts) => {
      most = darts;
      current?.roomFor(darts);
    },
    noDart: (dart) => {
      current?.noDart(dart);
      together.noDart(dart);
      together.touched();
    },
    touched: () => together.touched(),
  };
}
