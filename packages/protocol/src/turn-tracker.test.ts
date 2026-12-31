import { describe, expect, it } from "vitest";
import { TurnTracker, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
const tip = (boardX: number, boardY: number, segment: string, confidence = 0.8): Tip => ({
  boardX,
  boardY,
  segment,
  confidence,
});
const show = (t: TurnTracker, frames: number, ...darts: Tip[]) =>
  Array.from({ length: frames }, () => t.update({ boardFound: true, darts })).flat();
const run = (t: TurnTracker, frames: Tip[][]) => frames.flatMap((darts) => t.update({ boardFound: true, darts }));
const segments = (events: ReturnType<TurnTracker["update"]>) =>
  events.flatMap((e) => (e.type === "dart" ? [e.dart.segment] : []));
const takeouts = (events: ReturnType<TurnTracker["update"]>) => events.filter((e) => e.type === "takeout").length;

describe("room for another number of darts", () => {
  const see = (tracker: TurnTracker, n: number) => {
    const darts = Array.from({ length: n }, (_, i) => ({ boardX: 40 * i, boardY: 0, segment: "S6", confidence: 0.9 }));
    return Array.from({ length: 5 }, () => tracker.update({ boardFound: true, darts })).flat();
  };
  const count = (events: { type: string }[]) => events.filter((e) => e.type === "dart").length;

  it("tells a fourth one only while it may", () => {
    const tracker = new TurnTracker();
    see(tracker, 0);
    expect(count(see(tracker, 4))).toBe(3);
    tracker.roomFor(4);
    expect(count(see(tracker, 4))).toBe(1);
    expect(count(see(tracker, 5))).toBe(0);
  });

  it("goes back to three for a game", () => {
    const tracker = new TurnTracker();
    tracker.roomFor(4);
    see(tracker, 0);
    tracker.roomFor(3);
    expect(count(see(tracker, 4))).toBe(3);
  });
});

describe("TurnTracker with darts closer than the match radius", () => {
  it("counts a dart that lands within 10 mm of an earlier one", () => {
    const t = new TurnTracker();
    // Measured on DeepDarts photos: the first dart also reads 4 mm lower once the second one is in.
    expect(segments(show(t, 5, tip(-11.9, -117.8, "S20")))).toEqual(["S20"]);
    expect(segments(show(t, 5, tip(-21.8, -116.4, "S5"), tip(-12.1, -114.1, "S20", 0.5)))).toEqual(["S5"]);
  });

  it("counts three darts in one treble, landing one by one", () => {
    const t = new TurnTracker();
    const [a, b, c] = [tip(-6, -102, "T20"), tip(0, -103, "T20"), tip(6, -102, "T20")] as const;
    expect(segments(show(t, 4, a))).toEqual(["T20"]);
    expect(segments(show(t, 4, b, a))).toEqual(["T20"]);
    expect(segments(show(t, 4, c, b, a))).toEqual(["T20"]);
    expect(segments(show(t, 10, a, b, c))).toEqual([]);
  });

  it("counts three darts in one treble that are first seen together", () => {
    const t = new TurnTracker();
    expect(segments(show(t, 10, tip(-6, -102, "T20"), tip(0, -103, "T20"), tip(6, -102, "T20")))).toHaveLength(3);
  });

  it("counts a dart once while its measured position jitters", () => {
    const t = new TurnTracker();
    const jitter = [0, 7, -6, 3, -8, 9, -2, 5, -9, 8];
    const frames = [...jitter, ...jitter].map((d, i) => [tip(d / 2, -103 + jitter[(i + 3) % 10]! / 2, "T20")]);
    expect(segments(run(t, frames))).toEqual(["T20"]);
  });

  it("counts two close darts once each while both jitter", () => {
    const t = new TurnTracker();
    show(t, 3, tip(0, -103, "T20"));
    const jitter = [0, 2, -2, 1, -1, 2, 0, -2, 1, -1];
    const frames = jitter.map((d, i) => [tip(7 + d, -103, "T20"), tip(-d, -103 + jitter[(i + 5) % 10]!, "T20")]);
    expect(segments(run(t, frames))).toHaveLength(1);
    expect(t.dartsInTurn).toBe(2);
  });

  it("ignores an extra detection next to a counted dart that flickers", () => {
    const t = new TurnTracker();
    const dart = tip(0, -103, "T20");
    const extra = tip(3, -96, "S20", 0.35);
    show(t, 3, dart);
    // Never three frames in a row; in some frames only the extra one is seen, in place of the dart.
    const pattern = [
      [dart, extra],
      [dart, extra],
      [dart],
      [extra],
      [dart, extra],
      [extra],
      [dart],
      [extra, dart],
      [dart],
    ];
    expect(segments(run(t, [...pattern, ...pattern, ...pattern]))).toEqual([]);
  });

  it("does not count a dart again when its reading moves to a nearby spot for good", () => {
    const t = new TurnTracker();
    show(t, 3, tip(0, -103, "T20"));
    show(t, 1, tip(0, -103, "T20"), tip(3, -96, "S20", 0.35));
    // The new spot was a candidate, but the counted dart claims the only tip left.
    expect(segments(show(t, 10, tip(3, -96, "S20")))).toEqual([]);
  });

  it("keeps the count when one of two close darts is hidden for a few frames", () => {
    const t = new TurnTracker();
    const a = tip(0, -103, "T20");
    const b = tip(7, -103, "T20");
    show(t, 3, a);
    show(t, 3, a, b);
    const events = [...show(t, 4, b), ...show(t, 4, a, b), ...show(t, 4, a), ...show(t, 4, b, a)];
    expect(events).toEqual([]);
    expect(t.dartsInTurn).toBe(2);
  });

  it("gives a new dart its own segment, not that of the counted dart beside it", () => {
    const t = new TurnTracker();
    show(t, 3, tip(0, -96, "S20"));
    const [oldDart, newDart] = [tip(0, -93, "S20"), tip(0, -99, "T20")];
    // The last frame alone is ambiguous: the new tip reads closer to the counted position than the old one.
    const events = run(t, [
      [oldDart, newDart],
      [oldDart, newDart],
      [tip(0, -92, "S20"), tip(0, -98.5, "T20")],
    ]);
    expect(segments(events)).toEqual(["T20"]);
  });

  it("pairs every counted dart with a tip when the nearest pairs would leave one over", () => {
    const t = new TurnTracker();
    show(t, 3, tip(0, 50, "S3"));
    show(t, 3, tip(0, 50, "S3"), tip(9, 50, "S3"));
    // Both tips moved 6 mm the same way: the first is now nearest to the second dart.
    expect(segments(show(t, 6, tip(6, 50, "S3"), tip(15, 50, "S3")))).toEqual([]);
  });

  it("still reports one takeout after two close darts, and starts a new turn", () => {
    const t = new TurnTracker();
    const [a, b] = [tip(0, -103, "T20"), tip(7, -103, "T20")];
    show(t, 3, a);
    show(t, 3, a, b);
    // Taken out one by one, then an empty board.
    expect(show(t, 4, b)).toEqual([]);
    expect(show(t, 4)).toEqual([]);
    expect(takeouts(show(t, 6))).toBe(1);
    expect(t.dartsInTurn).toBe(0);
    expect(segments(show(t, 3, a))).toEqual(["T20"]);
  });
});

describe("TurnTracker confidence guard for close tips", () => {
  const dart = tip(0, -103, "T20", 0.8);
  const beside = (confidence: number) => tip(7, -103, "T20", confidence);

  it("does not count a steady weak tip beside a counted dart", () => {
    const t = new TurnTracker();
    show(t, 3, dart);
    expect(segments(show(t, 30, dart, beside(0.5)))).toEqual([]);
  });

  it("counts a close dart at or above the limit", () => {
    const t = new TurnTracker();
    show(t, 3, dart);
    expect(segments(show(t, 3, dart, beside(0.65)))).toEqual(["T20"]);
  });

  it("starts over after one weak frame", () => {
    const t = new TurnTracker();
    show(t, 3, dart);
    const strong = [dart, beside(0.8)];
    expect(segments(run(t, [strong, strong, [dart, beside(0.6)], strong, strong]))).toEqual([]);
    expect(segments(run(t, [strong]))).toEqual(["T20"]);
  });

  it("counts only the stronger of two close tips first seen together when the other is weak", () => {
    const strong = tip(0, -103, "T20", 0.6);
    const weak = tip(3, -96, "S20", 0.5);
    for (const tips of [
      [strong, weak],
      [weak, strong],
    ]) {
      const t = new TurnTracker();
      expect(segments(show(t, 20, ...tips))).toEqual(["T20"]);
    }
  });

  it("counts both of two close tips first seen together, the stronger first, when both are above the limit", () => {
    const strong = tip(0, -103, "T20", 0.9);
    const other = tip(3, -96, "S20", 0.7);
    for (const tips of [
      [strong, other],
      [other, strong],
    ]) {
      const t = new TurnTracker();
      expect(segments(show(t, 20, ...tips))).toEqual(["T20", "S20"]);
    }
  });

  it("keeps the normal limit for a weak tip further away", () => {
    const t = new TurnTracker();
    show(t, 3, dart);
    expect(segments(show(t, 3, dart, tip(11, -103, "S1", 0.35)))).toEqual(["S1"]);
  });

  it("takes the limit from the options", () => {
    const t = new TurnTracker({ closeMinConfidence: 0.4 });
    show(t, 3, dart);
    expect(segments(show(t, 3, dart, beside(0.5)))).toEqual(["T20"]);
    const defaults = new TurnTracker({ closeMinConfidence: undefined });
    show(defaults, 3, dart);
    expect(segments(show(defaults, 3, dart, beside(0.5)))).toEqual([]);
  });
});
