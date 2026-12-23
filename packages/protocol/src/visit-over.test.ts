import { describe, expect, it } from "vitest";
import { TurnTracker, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
const tip = (boardX: number, boardY: number, segment: string, confidence = 0.8): Tip => ({
  boardX,
  boardY,
  segment,
  confidence,
});
const show = (t: TurnTracker, frames: number, darts: Tip[], others: Tip[] = []) =>
  Array.from({ length: frames }, () => t.update({ boardFound: true, darts, others })).flat();
const darts = (events: ReturnType<TurnTracker["update"]>) =>
  events.flatMap((e) =>
    e.type === "dart"
      ? [`${e.dart.segment}${e.newVisit ? " new visit" : ""}`]
      : e.type === "takeout"
        ? ["takeout"]
        : [],
  );

const [a, b, c] = [tip(-11, -117, "S20"), tip(60, 90, "S15"), tip(-41, -136, "S5")];
const [d, e, f] = [tip(100, 0, "S6"), tip(0, 60, "S3"), tip(-100, 10, "S11")];
/** Something on the board that the model takes for a dart, and that never goes away. */
const logo = tip(20, 130, "S17", 0.45);

describe("TurnTracker when a person ends the visit", () => {
  it("goes on after a false tip had kept the visit from ending", () => {
    const t = new TurnTracker();
    show(t, 5, [logo]);
    show(t, 5, [a, b, logo]);
    expect(darts(show(t, 20, [logo]))).toEqual([]);
    expect(darts(show(t, 20, [d, logo]))).toEqual([]);

    t.visitOver();
    show(t, 6, [logo]);
    expect(darts(show(t, 5, [e, logo]))).toEqual(["S3 new visit"]);
    expect(darts(show(t, 5, [e, f, logo]))).toEqual(["S11"]);
    // Three darts and the false tip, which is stronger than one of them.
    expect(darts(show(t, 5, [e, f, logo, { ...a, confidence: 0.4 }]))).toEqual(["S20"]);
    // From now on it is known, so the visits end by themselves again.
    expect(darts(show(t, 8, [logo]))).toEqual(["takeout"]);
    expect(darts(show(t, 5, [b, logo]))).toEqual(["S15"]);
    expect(darts(show(t, 8, [logo]))).toEqual(["takeout"]);
  });

  it("doesn't count darts again that are still in the board, however they come out", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    t.visitOver();
    expect(darts(show(t, 30, [a, b, c]))).toEqual([]);
    expect(darts(show(t, 4, [b, c]))).toEqual([]);
    expect(darts(show(t, 4, [c]))).toEqual([]);
    expect(darts(show(t, 8, []))).toEqual(["takeout"]);
    expect(darts(show(t, 5, [a]))).toEqual(["S20"]);
  });

  it("doesn't count a dart that the camera had missed until then", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b]);
    // Too weak, or landed only just before.
    show(t, 5, [a, b], [{ ...c, confidence: 0.2 }]);
    show(t, 2, [a, b, d], [{ ...c, confidence: 0.2 }]);
    t.visitOver();
    expect(darts(show(t, 10, [a, b, d], [{ ...c, confidence: 0.4 }]))).toEqual([]);
    expect(darts(show(t, 10, [a, { ...c, confidence: 0.4 }]))).toEqual([]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
  });

  it("counts a new dart where one was that has come out", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, logo]);
    show(t, 10, [logo]);
    t.visitOver();
    show(t, 10, [logo]);
    expect(darts(show(t, 3, [a, logo]))).toEqual(["S20 new visit"]);
  });

  it("counts a clear dart where only something weak was", () => {
    const t = new TurnTracker();
    show(t, 5, [a], [{ ...c, confidence: 0.12 }]);
    t.visitOver();
    show(t, 6, [], [{ ...c, confidence: 0.12 }]);
    expect(darts(show(t, 3, [c]))).toEqual(["S5"]);
  });

  it("gives the darts back when that is undone", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b]);
    t.visitOver();
    show(t, 5, [a, b]);
    t.visitBack();
    expect(darts(show(t, 5, [a, b, c]))).toEqual(["S5"]);
    // They are darts again and not old: one that stays keeps the visit open.
    expect(darts(show(t, 10, [a]))).toEqual([]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
    // Nothing to give back any more.
    t.visitBack();
    expect(darts(show(t, 5, [a]))).toEqual(["S20"]);
  });

  it("changes nothing when the board was already empty", () => {
    const t = new TurnTracker();
    show(t, 5, [a, b, c]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
    t.visitOver();
    t.visitOver();
    expect(darts(show(t, 3, [a]))).toEqual(["S20"]);
    expect(darts(show(t, 5, []))).toEqual(["takeout"]);
  });

  it("never counts what a detector leaves out, without a person ending a visit", () => {
    const t = new TurnTracker();
    expect(darts(show(t, 10, [a, b, c], [d, { ...e, confidence: 0.2 }]))).toEqual(["S20", "S15", "S5"]);
    expect(darts(show(t, 5, [], [{ ...e, confidence: 0.2 }]))).toEqual(["takeout"]);
  });
});
