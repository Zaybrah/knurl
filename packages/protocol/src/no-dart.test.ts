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
const said = (events: ReturnType<TurnTracker["update"]>) =>
  events.flatMap((e) =>
    e.type === "dart"
      ? [`${e.dart.segment}${e.newVisit ? " new visit" : ""}`]
      : e.type === "unsure"
        ? [e.unsure ? "unsure" : "sure"]
        : e.type === "takeout"
          ? ["takeout"]
          : [],
  );
const at = ({ boardX, boardY, segment }: Tip, dx = 0) => ({ segment, x: boardX + dx, y: boardY });

const [a, b, c, d] = [tip(-11, -117, "S20"), tip(60, 90, "S15"), tip(100, 0, "S6"), tip(0, 60, "S3")];
/** Things on the board that the model takes for a dart, and that never go away. */
const logo = tip(20, 130, "S17");
const print = tip(120, 160, "MISS");
const print2 = tip(-120, 160, "MISS");

describe("TurnTracker when a person says that something was never a dart", () => {
  it("doesn't count it again, and counts one more dart", () => {
    const t = new TurnTracker();
    expect(said(show(t, 5, logo, a, b))).toHaveLength(3);
    // The visit is full.
    expect(said(show(t, 10, logo, a, b, c))).toEqual([]);
    t.noDart(at(logo));
    expect(said(show(t, 10, logo, a, b, c))).toEqual(["S6"]);
    // Three again.
    expect(said(show(t, 10, logo, a, b, c, d))).toEqual([]);
    expect(said(show(t, 10, logo))).toEqual(["takeout"]);
    // The next player has nothing to do with it either.
    expect(said(show(t, 10, logo))).toEqual([]);
    expect(said(show(t, 5, logo, a, b, d))).toHaveLength(3);
  });

  it("counts a dart that lands beside it, also when it is out of sight in that look", () => {
    const t = new TurnTracker();
    show(t, 5, logo, a);
    t.noDart(at(logo));
    expect(said(show(t, 5, logo, a))).toEqual([]);
    expect(said(show(t, 10, logo))).toEqual(["takeout"]);
    const beside = tip(35, 130, "S17");
    show(t, 1, beside);
    expect(said(show(t, 5, logo, beside))).toEqual(["S17"]);
    // A dart of an ended visit can be pushed aside, and is no new one then.
    const old = new TurnTracker();
    show(old, 5, logo);
    old.visitOver();
    show(old, 1, beside);
    expect(said(show(old, 5, beside))).toEqual([]);
  });

  it("counts a dart that it had seen already when the visit was full of print", () => {
    const t = new TurnTracker();
    show(t, 12);
    show(t, 5, a);
    expect(said(show(t, 5, a, print, print2))).toEqual(["MISS", "MISS"]);
    // These two are real, and clearer than the print. But the visit has three in the score.
    const [e, f] = [
      { ...b, confidence: 0.9 },
      { ...c, confidence: 0.9 },
    ];
    expect(said(show(t, 5, e, a, print, print2))).toEqual([]);
    expect(said(show(t, 5, e, f, a, print, print2))).toEqual([]);
    t.noDart(at(print));
    expect(said(show(t, 5, e, f, a, print, print2))).toEqual(["S15"]);
    t.noDart(at(print2));
    expect(said(show(t, 5, e, f, a, print, print2))).toEqual(["S6"]);
    expect(said(show(t, 5, print, print2))).toEqual(["takeout"]);
  });

  it("only makes room for what the score had", () => {
    const t = new TurnTracker();
    show(t, 12);
    show(t, 5, a, b, print);
    const e = { ...c, confidence: 0.9 };
    // Another camera counted these two, and somebody took them out. So the score has three of this camera's still.
    t.noDart(at(d));
    expect(said(show(t, 5, e, a, b, print))).toEqual([]);
    t.noDart(at(e));
    const g = { ...d, confidence: 0.95 };
    expect(said(show(t, 5, g, e, a, b, print))).toEqual([]);
    // Nothing that was seen in this visit comes after it.
    t.noDart(at(print));
    t.visitOver();
    expect(said(show(t, 5, g, e, a, b, print))).toEqual([]);
  });

  it("goes on when it was the only one", () => {
    const t = new TurnTracker();
    show(t, 5, logo);
    t.noDart(at(logo));
    expect(said(show(t, 10, logo))).toEqual([]);
    // Out of sight for a moment: nobody took anything out.
    expect(said(show(t, 10))).toEqual([]);
    expect(said(show(t, 5, logo, a))).toEqual(["S20"]);
    expect(said(show(t, 10, logo))).toEqual(["takeout"]);
  });

  it("no longer asks whether the darts are out when that was about this one", () => {
    const t = new TurnTracker();
    const weak = { ...logo, confidence: 0.4 };
    show(t, 5, weak);
    expect(said(show(t, 10))).toEqual(["unsure"]);
    t.noDart(at(weak));
    expect(said(show(t, 10))).toEqual(["sure"]);
  });

  it("asks when only darts are left that were hard to see", () => {
    const t = new TurnTracker();
    show(t, 5, logo, { ...a, confidence: 0.4 });
    t.noDart(at(logo));
    show(t, 5, logo, { ...a, confidence: 0.4 });
    expect(said(show(t, 10, logo))).toEqual(["unsure"]);
  });

  it("finds the one that another camera measured", () => {
    const close = tip(31, 130, "S17");
    const t = new TurnTracker();
    show(t, 5, logo, close, a);
    t.noDart(at(close, 4));
    // Of the two it is the nearest, so `logo` still has to come out.
    expect(said(show(t, 10, logo, close))).toEqual([]);
    expect(said(show(t, 10, close))).toEqual(["takeout"]);
  });

  it("leaves everything as it is when it has nothing there", () => {
    const t = new TurnTracker();
    show(t, 5, logo, a, b);
    for (let i = 0; i < 3; i++) t.noDart(at(logo, 16));
    t.noDart({ segment: "S17" });
    expect(said(show(t, 10, logo, a, b, c))).toEqual([]);
    expect(said(show(t, 10, logo))).toEqual([]);
  });

  it("doesn't touch a visit that a person ended", () => {
    const t = new TurnTracker();
    show(t, 5, a);
    t.visitOver();
    t.noDart(at(a));
    expect(said(show(t, 5, a, b))).toEqual(["S15 new visit"]);
  });
});
