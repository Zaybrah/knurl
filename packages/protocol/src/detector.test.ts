import { afterEach, describe, expect, it, vi } from "vitest";
import { fromFrameDetector, manualDetector, TurnTracker, type DetectorEvent, type FrameResult } from "./detector";

const tip = (x: number, y: number, segment = "S20", confidence = 0.9) => ({
  boardX: x,
  boardY: y,
  segment,
  confidence,
});
const frame = (...darts: ReturnType<typeof tip>[]): FrameResult => ({ boardFound: true, darts });
const feed = (t: TurnTracker, frames: FrameResult[]) => frames.flatMap((f) => t.update(f));
const darts = (events: DetectorEvent[]) => events.filter((e) => e.type === "dart");

describe("TurnTracker", () => {
  it("reports ready, then a dart once it has been stable for 3 frames", () => {
    const t = new TurnTracker();
    const a = tip(0, -103, "T20");
    expect(t.update(frame(a))).toEqual([{ type: "status", status: "ready" }]);
    expect(t.update(frame(a))).toEqual([]);
    expect(t.update(frame(a))).toEqual([{ type: "dart", dart: { segment: "T20", x: 0, y: -103, confidence: 0.9 } }]);
    expect(feed(t, [frame(a), frame(a)])).toEqual([]);
  });

  it("ignores a tip that flickers in for one frame", () => {
    const t = new TurnTracker();
    expect(darts(feed(t, [frame(tip(0, 50)), frame(), frame(tip(0, 50)), frame()]))).toEqual([]);
  });

  it("tracks a jittering tip as one dart and finds three separate darts", () => {
    const t = new TurnTracker();
    const a = tip(0, -103);
    const b = tip(40, 40, "S3");
    const c = tip(-60, 0, "S11");
    const events = feed(t, [
      frame(a),
      frame(tip(1, -102)),
      frame(tip(0.5, -103.5)),
      frame(a, b),
      frame(a, b),
      frame(a, b),
      frame(a, b, c),
      frame(a, b, c),
      frame(a, b, c),
    ]);
    expect(darts(events).map((e) => e.type === "dart" && e.dart.segment)).toEqual(["S20", "S3", "S11"]);
    expect(t.dartsInTurn).toBe(3);
  });

  it("reports a takeout after 5 empty frames, then starts a new turn", () => {
    const t = new TurnTracker();
    const a = tip(0, -103);
    feed(t, [frame(a), frame(a), frame(a)]);
    const empty = feed(t, [frame(), frame(), frame(), frame()]);
    expect(empty).toEqual([]);
    expect(t.update(frame())).toEqual([{ type: "takeout" }]);
    expect(t.dartsInTurn).toBe(0);
    expect(darts(feed(t, [frame(a), frame(a), frame(a)]))).toHaveLength(1);
  });

  it("does not report a takeout with no darts in the turn", () => {
    const t = new TurnTracker();
    expect(
      feed(
        t,
        Array.from({ length: 10 }, () => frame()),
      ).filter((e) => e.type === "takeout"),
    ).toEqual([]);
  });

  it("reports when the board is lost and found, and ignores low-confidence tips", () => {
    const t = new TurnTracker();
    expect(t.update({ boardFound: false, darts: [] })).toEqual([{ type: "status", status: "no-board" }]);
    expect(t.update(frame(tip(0, 0, "DB", 0.1)))).toEqual([{ type: "status", status: "ready" }]);
    expect(darts(feed(t, [frame(tip(0, 0, "DB", 0.1)), frame(tip(0, 0, "DB", 0.1))]))).toEqual([]);
  });

  it("counts at most three darts per turn", () => {
    const t = new TurnTracker();
    const all = [tip(0, -103), tip(40, 40), tip(-60, 0), tip(0, 100)];
    expect(darts(feed(t, [frame(...all), frame(...all), frame(...all)]))).toHaveLength(3);
  });
});

describe("manualDetector", () => {
  it("emits taps and takeouts while started", async () => {
    const d = manualDetector();
    const events: DetectorEvent[] = [];
    d.tap({ segment: "S1" });
    await d.start({ video: null, emit: (e) => events.push(e), signal: controller().signal });
    d.tap({ segment: "T20", x: 0, y: -103 });
    d.takeout();
    await d.stop();
    d.tap({ segment: "S5" });
    expect(events).toEqual([
      { type: "status", status: "ready" },
      { type: "dart", dart: { segment: "T20", x: 0, y: -103 } },
      { type: "takeout" },
    ]);
  });
});

describe("fromFrameDetector", () => {
  it("runs the model on frames and emits tracked darts until stopped", async () => {
    vi.useFakeTimers();
    const results = [frame(tip(0, -103, "T20")), frame(tip(0, -103, "T20")), frame(tip(0, -103, "T20"))];
    const detect = vi.fn((_: object) => Promise.resolve(results.shift() ?? frame(tip(0, -103, "T20"))));
    let t = 0;
    const d = fromFrameDetector({ id: "fake", label: "Fake", detector: { detect }, maxFps: 10, now: () => t });
    const events: DetectorEvent[] = [];
    const ac = controller();
    await d.start({ video: {}, emit: (e) => events.push(e), signal: ac.signal });
    for (let i = 0; i < 5; i++) {
      t += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    ac.abort();
    const calls = detect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(detect.mock.calls.length).toBe(calls);
    expect(events[0]).toEqual({ type: "status", status: "starting" });
    expect(events).toContainEqual({ type: "dart", dart: { segment: "T20", x: 0, y: -103, confidence: 0.9 } });
    vi.useRealTimers();
  });

  /** Every look waits for its answer, so that something can happen in the meantime. */
  async function slowly() {
    vi.useFakeTimers();
    const answers: ((f: FrameResult | null) => void)[] = [];
    let t = 0;
    const d = fromFrameDetector({
      ...{ id: "fake", label: "Fake", maxFps: 10, now: () => t },
      detector: { detect: () => new Promise<FrameResult | null>((r) => answers.push(r)) },
    });
    const events: DetectorEvent[] = [];
    await d.start({ video: {}, emit: (e) => events.push(e), signal: controller().signal });
    const wait = async (ms: number) => {
      t += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    const look = async (f: FrameResult | null, meanwhile = () => {}, ms = 100) => {
      await wait(100);
      meanwhile();
      await wait(ms);
      answers.shift()!(f);
      await wait(0);
    };
    return { d, look, counted: () => darts(events).length, events, clock: () => t };
  }
  afterEach(() => void vi.useRealTimers());

  it("doesn't give a dart to the next player when the visit ended while the model looked at it", async () => {
    const { d, look, counted } = await slowly();
    const a = tip(0, -103);
    await look(frame());
    // Someone presses Next just after this picture was made, and the dart is in it for the first time.
    await look(frame(a), () => d.visitOver!());
    for (let i = 0; i < 6; i++) await look(frame(a));
    expect(counted()).toBe(0);
    const b = tip(60, 0);
    for (let i = 0; i < 3; i++) await look(frame(a, b));
    expect(counted()).toBe(1);
  });

  it("says that such a dart was set aside when nothing counted in that visit", async () => {
    const [a, b] = [tip(0, -103), tip(60, 0)];
    const asides = (events: DetectorEvent[]) => events.filter((e) => e.type === "aside").length;
    const early = await slowly();
    await early.look(frame());
    await early.look(frame(a), () => early.d.visitOver!(true));
    for (let i = 0; i < 6; i++) await early.look(frame(a));
    expect([early.counted(), asides(early.events)]).toEqual([0, 1]);
    // Not for the visit after it.
    await early.look(frame(a, b), () => early.d.visitOver!());
    for (let i = 0; i < 6; i++) await early.look(frame(a, b));
    expect([early.counted(), asides(early.events)]).toEqual([0, 1]);
  });

  it("does so for each of two that come right after each other", async () => {
    const { d, look, counted } = await slowly();
    const a = tip(0, -103);
    await look(frame(), () => d.visitOver!());
    await look(frame(), () => d.visitOver!());
    for (let i = 0; i < 6; i++) await look(frame(a));
    expect(counted()).toBe(0);
  });

  it("waits for the first picture that shows the board, when somebody is in front of it", async () => {
    const { d, look, counted } = await slowly();
    const [a, b] = [tip(0, -103), tip(60, 0)];
    await look(frame(), () => d.visitOver!());
    for (let i = 0; i < 4; i++) await look({ boardFound: false, darts: [] });
    for (let i = 0; i < 6; i++) await look(frame(a));
    expect(counted()).toBe(0);
    for (let i = 0; i < 3; i++) await look(frame(a, b));
    expect(counted()).toBe(1);
  });

  it("goes on with the visit when that was undone during the same look", async () => {
    const { d, look, counted } = await slowly();
    const a = tip(0, -103);
    await look(frame());
    await look(frame(a), () => {
      d.visitOver!();
      d.visitBack!();
    });
    await look(frame(a));
    await look(frame(a));
    expect(counted()).toBe(1);
  });

  it("sees a dart a little later when a picture says nothing yet, and counts it once", async () => {
    const { look, counted, events } = await slowly();
    const [a, b] = [tip(0, -103), tip(60, 0)];
    for (let i = 0; i < 4; i++) await look(frame(a));
    for (let i = 0; i < 6; i++) await look(null);
    expect(counted()).toBe(1);
    for (let i = 0; i < 6; i++) await look(frame(a, b));
    expect(counted()).toBe(2);
    expect(events.filter((e) => e.type !== "dart")).toHaveLength(2);
  });

  it("doesn't give that dart to the next player when the visit ended meanwhile", async () => {
    const { d, look, counted } = await slowly();
    const a = tip(0, -103);
    await look(frame());
    await look(null);
    // The dart lands, and someone presses Next, all while the pictures say nothing.
    await look(null, () => d.visitOver!());
    for (let i = 0; i < 3; i++) await look(null);
    for (let i = 0; i < 6; i++) await look(frame(a));
    expect(counted()).toBe(0);
    for (let i = 0; i < 3; i++) await look(frame(a, tip(60, 0)));
    expect(counted()).toBe(1);
  });

  it("begins again when a frame says so: what is in the board is new to it, as after a start", async () => {
    const { look, counted, events } = await slowly();
    const a = tip(0, -103);
    for (let i = 0; i < 4; i++) await look(frame(a));
    await look(null);
    await look({ ...frame(a), after: "again" });
    expect(events.slice(-2)).toEqual([
      { type: "status", status: "starting", again: true },
      { type: "status", status: "ready" },
    ]);
    for (let i = 0; i < 3; i++) await look(frame(a));
    expect(counted()).toBe(2);
  });

  it("counts again in a place that was no dart, once the phone was moved", async () => {
    const { d, look, counted } = await slowly();
    const a = tip(0, -103);
    for (let i = 0; i < 4; i++) await look(frame(a));
    d.noDart!({ segment: "T20", x: 0, y: -103 });
    for (let i = 0; i < 4; i++) await look(frame(a));
    expect(counted()).toBe(1);
    await look({ ...frame(a), moved: true });
    for (let i = 0; i < 3; i++) await look(frame(a));
    expect(counted()).toBe(2);
  });

  it("knows nothing of a Next from before it began again, or from before a start", async () => {
    const { d, look, counted, events } = await slowly();
    const a = tip(0, -103);
    // Whoever hears of this dart has to decide whose it is, and needs to hear when it is taken out.
    await look(frame());
    await look(null, () => d.visitOver!());
    await look({ ...frame(a), after: "again" });
    for (let i = 0; i < 2; i++) await look(frame(a));
    expect(counted()).toBe(1);

    await d.stop();
    d.visitOver!();
    await d.start({ video: {}, emit: (e) => events.push(e), signal: controller().signal });
    for (let i = 0; i < 3; i++) await look(frame(a));
    expect(counted()).toBe(2);
  });

  it("takes a dart that is new after a gap for an old one, and still sees when the darts of the visit are out", async () => {
    const { look, counted, events } = await slowly();
    const [a, b] = [tip(0, -103), tip(60, 0)];
    for (let i = 0; i < 4; i++) await look(frame(a));
    for (let i = 0; i < 6; i++) await look(null);
    await look({ ...frame(a, b), after: "gap" });
    for (let i = 0; i < 8; i++) await look(frame(a, b));
    expect(counted()).toBe(1);
    expect(events.filter((e) => e.type === "takeout")).toEqual([]);
    // The dart of the visit is out. The other one stays, and can be the next player's.
    for (let i = 0; i < 6; i++) await look(frame(b));
    expect(events.filter((e) => e.type === "takeout")).toHaveLength(1);
    for (let i = 0; i < 6; i++) await look(frame(b, a));
    expect(counted()).toBe(2);
  });

  it("goes on with its darts when the pictures stopped for a while and then say nothing yet", async () => {
    const { look, events, counted } = await slowly();
    const a = tip(0, -103);
    for (let i = 0; i < 4; i++) await look(frame(a));
    await look(null, () => {}, 4000);
    const statuses = () => events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses()).toEqual(["starting", "ready", "paused", "ready"]);
    for (let i = 0; i < 6; i++) await look(frame(a));
    expect(counted()).toBe(1);
  });

  it("isn't paused while it is still busy with one picture, as on a slow phone", async () => {
    vi.useFakeTimers();
    let t = 0;
    let busy: (() => void) | undefined;
    const answers: ((f: FrameResult) => void)[] = [];
    const d = fromFrameDetector({
      ...{ id: "fake", label: "Fake", maxFps: 10, now: () => t },
      detector: {
        detect: (_: object, _stopped, b) => {
          busy = b;
          return new Promise<FrameResult>((r) => answers.push(r));
        },
      },
    });
    const events: DetectorEvent[] = [];
    await d.start({ video: {}, emit: (e) => events.push(e), signal: controller().signal });
    const wait = async (ms: number) => {
      for (let i = 0; i < ms; i += 100) {
        t += 100;
        await vi.advanceTimersByTimeAsync(100);
      }
    };
    await wait(200);
    for (let i = 0; i < 3; i++) {
      await wait(2000);
      busy!();
    }
    answers.shift()!(frame());
    await wait(100);
    expect(events).toEqual([
      { type: "status", status: "starting" },
      { type: "status", status: "ready" },
    ]);
    // One that hangs is.
    await wait(4000);
    expect(events.at(-1)).toEqual({ type: "status", status: "paused" });
  });

  it("goes by when the picture was made, and not by when the answer came", async () => {
    const { look, events } = await slowly();
    const weak = tip(0, -103, "S20", 0.4);
    for (let i = 0; i < 3; i++) await look(frame(weak));
    // The board is out of view in one picture, 100 ms before the next, whose answer takes a second.
    await look({ boardFound: false, darts: [] });
    await look(frame(), () => {}, 1000);
    for (let i = 0; i < 6; i++) await look(frame());
    // Nobody was in front of the board, so it can't know that the weak dart is out.
    expect(events.filter((e) => e.type === "takeout")).toEqual([]);
    // From the first empty picture to the fifth, and not a second longer because of that one slow answer.
    expect(events).toContainEqual({ type: "unsure", unsure: true, goneFor: 1700 });
  });

  it.each([
    ["a weak dart that goes out of sight", 0.4],
    ["a dart that is taken out", 0.9],
  ])("needs the same looks for %s, however long each one takes", async (_, confidence) => {
    /** In which look each event came. */
    const run = async (takes: number) => {
      const { look, events } = await slowly();
      const a = tip(0, -103, "S20", confidence);
      const said: string[] = [];
      const pictures = [frame(), frame(a), frame(a), frame(a), frame(a), ...Array.from({ length: 12 }, () => frame())];
      for (const [i, picture] of pictures.entries()) {
        const before = events.length;
        // The next picture is only made after the answer.
        await look(picture, () => {}, takes);
        for (const e of events.slice(before)) said.push(`${i} ${JSON.stringify({ ...e, goneFor: undefined })}`);
      }
      vi.useRealTimers();
      return said;
    };
    const quick = await run(10);
    expect(quick.length).toBeGreaterThan(2);
    expect(await run(1000)).toEqual(quick);
  });

  it.each([10, 400, 1000])("knows since when a weak dart is gone, when each look takes %i ms", async (takes) => {
    const { look, events, clock } = await slowly();
    const weak = tip(0, -103, "S20", 0.4);
    await look(frame());
    for (let i = 0; i < 3; i++) await look(frame(weak), () => {}, takes);
    let gone = 0;
    for (let i = 0; i < 5; i++) {
      await look(frame(), () => {}, takes);
      gone ||= clock();
    }
    // The page counts on from here, so it asks as long after the first empty look as it says, however slow the phone is.
    const e = events.at(-1);
    expect(e?.type === "unsure" && clock() - e.goneFor!).toBe(gone);
  });

  it("requires a camera", async () => {
    const d = fromFrameDetector({ id: "fake", label: "Fake", detector: { detect: () => Promise.resolve(frame()) } });
    await expect(d.start({ video: null, emit: () => {}, signal: controller().signal })).rejects.toThrow(
      "needs the camera",
    );
  });
});

/** A minimal AbortController that matches AbortSignalLike. */
function controller() {
  const listeners = new Set<() => void>();
  const signal = {
    aborted: false,
    addEventListener: (_: "abort", l: () => void) => void listeners.add(l),
    removeEventListener: (_: "abort", l: () => void) => void listeners.delete(l),
    listeners,
  };
  return {
    signal,
    abort() {
      signal.aborted = true;
      [...listeners].forEach((l) => l());
    },
  };
}

describe("fromFrameDetector lifecycle", () => {
  const stable = () => frame(tip(0, -103, "T20"));
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is not stopped by aborting the signal of an earlier start", async () => {
    vi.useFakeTimers();
    const detect = vi.fn((_: object) => Promise.resolve(stable()));
    let t = 0;
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t });
    const first = controller();
    await d.start({ video: {}, emit: () => {}, signal: first.signal });
    await d.stop();
    expect(first.signal.listeners.size).toBe(0);
    const second = controller();
    await d.start({ video: {}, emit: () => {}, signal: second.signal });
    first.abort();
    const before = detect.mock.calls.length;
    for (let i = 0; i < 3; i++) {
      t += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(detect.mock.calls.length).toBeGreaterThan(before);
  });

  it("stops the previous loop when started again without stop()", async () => {
    vi.useFakeTimers();
    const videos: object[] = [];
    const detect = vi.fn((v: object) => {
      videos.push(v);
      return Promise.resolve(stable());
    });
    let t = 0;
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t });
    const v1 = {};
    const v2 = {};
    await d.start({ video: v1, emit: () => {}, signal: controller().signal });
    t += 100;
    await vi.advanceTimersByTimeAsync(100);
    await d.start({ video: v2, emit: () => {}, signal: controller().signal });
    videos.length = 0;
    for (let i = 0; i < 3; i++) {
      t += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(videos.length).toBeGreaterThan(0);
    expect(videos.every((v) => v === v2)).toBe(true);
  });

  it("does nothing with a signal that is already aborted", async () => {
    vi.useFakeTimers();
    const detect = vi.fn((_: object) => Promise.resolve(stable()));
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect } });
    const c = controller();
    c.abort();
    const events: DetectorEvent[] = [];
    await d.start({ video: {}, emit: (e) => events.push(e), signal: c.signal });
    await vi.advanceTimersByTimeAsync(1000);
    expect(detect).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("recovers from a failed frame back to ready", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const detect = vi.fn((_: object) =>
      ++calls === 3 ? Promise.reject(new Error("dropped frame")) : Promise.resolve(stable()),
    );
    let t = 0;
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t });
    const events: DetectorEvent[] = [];
    await d.start({ video: {}, emit: (e) => events.push(e), signal: controller().signal });
    for (let i = 0; i < 8; i++) {
      t += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    const statuses = events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toEqual(["starting", "ready", "error", "ready"]);
    expect(events.filter((e) => e.type === "dart")).toHaveLength(1);
  });

  it("keeps running when the host's emit callback throws", async () => {
    vi.useFakeTimers();
    const detect = vi.fn((_: object) => Promise.resolve(stable()));
    let t = 0;
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t });
    const events: DetectorEvent[] = [];
    let thrown = 0;
    await d.start({
      video: {},
      emit: (e) => {
        events.push(e);
        if (e.type === "dart" && thrown++ === 0) throw new Error("host bug");
      },
      signal: controller().signal,
    });
    for (let i = 0; i < 6; i++) {
      t += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(events.some((e) => e.type === "status" && e.status === "error")).toBe(true);
    const callsAfterError = detect.mock.calls.length;
    t += 100;
    await vi.advanceTimersByTimeAsync(100);
    expect(detect.mock.calls.length).toBeGreaterThan(callsAfterError);
  });

  // Timers exist everywhere, but this package has no DOM or Node types.
  const later = (ms: number) =>
    new Promise<void>((ok) =>
      (globalThis as unknown as { setTimeout(f: () => void, ms: number): void }).setTimeout(ok, ms),
    );
  /** A video whose frame callbacks can stay away, while its frame count says whether there are new pictures. */
  const camera = () => {
    const callbacks = new Map<number, () => void>();
    let handles = 0;
    const video = {
      frames: 1,
      requestVideoFrameCallback: (cb: () => void) => (callbacks.set(++handles, cb), handles),
      cancelVideoFrameCallback: (h: number) => void callbacks.delete(h),
      getVideoPlaybackQuality: () => ({ totalVideoFrames: video.frames }),
    };
    return {
      video,
      waiting: () => callbacks.size,
      present: () => [...callbacks].forEach(([h, cb]) => (callbacks.delete(h), cb())),
    };
  };
  const run = async (detect: (v: object) => Promise<FrameResult>, video: object) => {
    vi.useFakeTimers();
    let t = 0;
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t });
    const events: DetectorEvent[] = [];
    await d.start({ video, emit: (e) => events.push(e), signal: controller().signal });
    return {
      stop: () => d.stop(),
      statuses: () => events.flatMap((e) => (e.type === "status" ? [e.status] : [])),
      darts: () => events.filter((e) => e.type === "dart").length,
      pass: async (ms: number, each: () => void = () => {}) => {
        for (let i = 0; i < ms; i += 50) {
          t += 50;
          each();
          await vi.advanceTimersByTimeAsync(50);
        }
      },
    };
  };

  it("goes on by itself when frame callbacks stay away", async () => {
    const c = camera();
    const detect = vi.fn((_: object) => Promise.resolve(stable()));
    const r = await run(detect, c.video);
    await r.pass(3000, () => c.video.frames++);
    expect(r.darts()).toBe(1);
    expect(r.statuses()).toEqual(["starting", "ready"]);
    await r.stop();
    expect(c.waiting()).toBe(0);
  });

  it("never runs two passes at once, or more than maxFps, whoever calls first", async () => {
    const c = camera();
    let busy = 0;
    let most = 0;
    const detect = vi.fn(async (_: object) => {
      most = Math.max(most, ++busy);
      await later(700);
      busy--;
      return stable();
    });
    const r = await run(detect, c.video);
    await r.pass(7000, () => (c.video.frames++, c.present()));
    expect(most).toBe(1);
    expect(detect.mock.calls.length).toBeGreaterThan(5);
    await r.stop();

    const quick = vi.fn((_: object) => Promise.resolve(stable()));
    const q = await run(quick, c.video);
    await q.pass(2000, () => (c.video.frames++, c.present()));
    expect(quick.mock.calls.length).toBeLessThanOrEqual(21);
    await q.stop();
  });

  it("says it is paused when no new frame comes in, and recovers by itself", async () => {
    const c = camera();
    let darts = [tip(0, -103, "T20")];
    const detect = vi.fn((_: object) => Promise.resolve(frame(...darts)));
    const r = await run(detect, c.video);
    await r.pass(1000, () => (c.video.frames++, c.present()));
    // The picture is frozen: looking at it again says nothing.
    await r.pass(500);
    const before = detect.mock.calls.length;
    await r.pass(2000);
    expect(r.statuses()).toEqual(["starting", "ready"]);
    await r.pass(2000);
    expect(r.statuses()).toEqual(["starting", "ready", "paused"]);
    expect(detect.mock.calls.length).toBe(before);
    darts = [...darts, tip(40, 40, "S18")];
    await r.pass(1000, () => (c.video.frames++, c.present()));
    expect(r.statuses()).toEqual(["starting", "ready", "paused", "ready"]);
    expect(r.darts()).toBe(2);
    await r.stop();
    await r.pass(5000);
    expect(r.statuses()).toHaveLength(4);
  });

  it("also says so when the model hangs, or when a video without a frame count is paused", async () => {
    const hanging = await run(() => new Promise<FrameResult>(() => {}), {});
    await hanging.pass(5000);
    expect(hanging.statuses()).toEqual(["starting", "paused"]);
    await hanging.stop();

    const video = { paused: false };
    const r = await run(() => Promise.resolve(stable()), video);
    await r.pass(1000);
    video.paused = true;
    await r.pass(5000);
    video.paused = false;
    await r.pass(1000);
    expect(r.statuses()).toEqual(["starting", "ready", "paused", "ready"]);
    await r.stop();
  });

  it("doesn't confirm a dart from one frozen picture when the browser doesn't count frames", async () => {
    vi.useFakeTimers();
    let t = 0;
    let picture = 0;
    let last = -1;
    const video = { currentTime: 0, paused: false };
    const detect = vi.fn((_: object) => Promise.resolve(stable()));
    const hasNewPicture = () => {
      const isNew = picture !== last;
      last = picture;
      return isNew;
    };
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => t, hasNewPicture });
    const events: DetectorEvent[] = [];
    await d.start({ video, emit: (e) => events.push(e), signal: controller().signal });
    const pass = async (ms: number, moves: boolean, runs = true) => {
      for (let i = 0; i < ms; i += 50) {
        t += 50;
        if (moves) picture++;
        if (runs) video.currentTime += 0.05;
        await vi.advanceTimersByTimeAsync(50);
      }
    };
    const statuses = () => events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    await pass(6000, false);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === "dart")).toBe(false);
    expect(statuses()).toEqual(["starting", "ready", "paused"]);
    await pass(1000, true);
    expect(statuses()).toEqual(["starting", "ready", "paused", "ready"]);
    expect(events.filter((e) => e.type === "dart")).toHaveLength(1);
    // Its clock stands still.
    await pass(5000, true, false);
    expect(statuses()).toEqual(["starting", "ready", "paused", "ready", "paused"]);
    await d.stop();
  });

  it("leaves no timer behind when the host stops it while handling a status", async () => {
    for (const at of ["starting", "paused"]) {
      vi.useFakeTimers();
      let t = 0;
      const d = fromFrameDetector({
        id: "f",
        label: "F",
        detector: { detect: () => new Promise<FrameResult>(() => {}) },
        now: () => t,
      });
      await d.start({
        video: {},
        emit: (e) => {
          if (e.type === "status" && e.status === at) void d.stop();
        },
        signal: controller().signal,
      });
      for (let i = 0; i < 100; i++) {
        t += 50;
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(vi.getTimerCount(), at).toBe(0);
    }
  });

  it("emits nothing after stop, even when a pending frame fails", async () => {
    vi.useFakeTimers();
    let reject: (e: Error) => void = () => {};
    const detect = vi.fn((_: object) => new Promise<FrameResult>((_, r) => (reject = r)));
    const d = fromFrameDetector({ id: "f", label: "F", detector: { detect }, now: () => 1000 });
    const events: DetectorEvent[] = [];
    await d.start({ video: {}, emit: (e) => events.push(e), signal: controller().signal });
    await vi.advanceTimersByTimeAsync(200);
    expect(detect).toHaveBeenCalledTimes(1);
    await d.stop();
    reject(new Error("model disposed"));
    await vi.advanceTimersByTimeAsync(200);
    expect(events).toEqual([{ type: "status", status: "starting" }]);
  });
});

describe("fromFrameDetector and a pass that is still going", () => {
  it("tells the pass when it is no longer wanted, also when another start came", async () => {
    vi.useFakeTimers();
    const asked: (() => boolean)[] = [];
    const d = fromFrameDetector({
      id: "x",
      label: "x",
      detector: {
        detect: (_: object, stopped) => {
          asked.push(stopped!);
          return new Promise<FrameResult>(() => {});
        },
      },
    });
    const start = () => d.start({ video: {}, emit: () => {}, signal: controller().signal });
    await start();
    await vi.advanceTimersByTimeAsync(200);
    expect(asked.map((stopped) => stopped())).toEqual([false]);
    await start();
    await vi.advanceTimersByTimeAsync(200);
    expect(asked.map((stopped) => stopped())).toEqual([true, false]);
    await d.stop();
    expect(asked.map((stopped) => stopped())).toEqual([true, true]);
    vi.useRealTimers();
  });
});

describe("fromFrameDetector and the last picture", () => {
  it("lets the model release it at every stop: by hand, by the signal and by another start", async () => {
    vi.useFakeTimers();
    let released = 0;
    const d = fromFrameDetector({
      id: "x",
      label: "x",
      detector: { detect: () => Promise.resolve(frame()), release: () => void released++ },
    });
    const start = (c = controller()) => d.start({ video: {}, emit: () => {}, signal: c.signal }).then(() => c);
    await start();
    await vi.advanceTimersByTimeAsync(500);
    expect(released).toBe(0);
    await start();
    expect(released).toBe(1);
    await d.stop();
    await d.stop();
    expect(released).toBe(2);
    (await start()).abort();
    expect(released).toBe(3);
    vi.useRealTimers();
  });
});

describe("TurnTracker options and matching", () => {
  it("keeps defaults for options passed as undefined", () => {
    const t = new TurnTracker({ stableFrames: undefined, minConfidence: undefined, matchRadiusMm: undefined });
    const a = tip(0, -103);
    expect(darts(feed(t, [frame(a), frame(a), frame(a)]))).toHaveLength(1);
  });

  it("continues each earlier candidate into at most one tip", () => {
    const t = new TurnTracker();
    // One candidate at x=0; then two tips 16 mm apart, both within 10 mm of it.
    feed(t, [frame(tip(0, 50)), frame(tip(0, 50))]);
    const events = feed(t, [frame(tip(-8, 50), tip(8, 50))]);
    // Only the nearest (first, equal distance) continues and reaches 3 frames; the other is new.
    expect(darts(events)).toHaveLength(1);
  });
});
