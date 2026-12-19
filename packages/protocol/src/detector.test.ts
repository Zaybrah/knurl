import { describe, expect, it, vi } from "vitest";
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
    await d.start({ video: null, emit: (e) => events.push(e), signal: new AbortController().signal });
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
    const ac = new AbortController();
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

  it("requires a camera", async () => {
    const d = fromFrameDetector({ id: "fake", label: "Fake", detector: { detect: () => Promise.resolve(frame()) } });
    await expect(d.start({ video: null, emit: () => {}, signal: new AbortController().signal })).rejects.toThrow(
      "needs the camera",
    );
  });
});
