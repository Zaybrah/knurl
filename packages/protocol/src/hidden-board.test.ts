/** Somebody was in front of the board for a while. The page has more of this in apps/web/src/twenty.test.ts. */
import { segmentAt } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import type { FrameDart } from "./detector-types";
import { TurnTracker } from "./turn-tracker";

const tip = (x: number, y: number, confidence = 0.9): FrameDart => ({
  ...{ boardX: x, boardY: y, segment: segmentAt(x, y), confidence },
});
const [T20, S6, D3] = [tip(0, -103), tip(120, 0), tip(0, 165)];

/** A camera page that has been open for a minute, with 5 looks a second. Gives the darts, and "out" for a takeout, "aside" and "empty". */
function camera() {
  const tracker = new TurnTracker();
  let at = 60_000;
  const look = (boardFound: boolean, times: number, darts: FrameDart[]) => {
    const out: string[] = [];
    for (let i = 0; i < times; i++)
      for (const e of tracker.update({ boardFound, darts }, (at += 200)))
        if (e.type === "dart") out.push(e.dart.segment);
        else if (e.type === "takeout") out.push("out");
        else if (e.type === "aside") out.push(e.aside ? "aside" : "empty");
    return out;
  };
  return {
    tracker,
    sees: (times: number, ...darts: FrameDart[]) => look(true, times, darts),
    hidden: (seconds: number) => void look(false, seconds * 5, []),
    /** No new pictures, such as with another app open on the phone. */
    standsStill: (seconds: number) => void (at += seconds * 1000),
  };
}

it("counts the darts that are in the board when it finds it for the first time, however long that took", () => {
  const c = camera();
  c.hidden(30);
  expect(c.sees(4, T20, S6)).toEqual(["T20", "S6"]);
});

it("ends the visit, and doesn't count the new dart, when none of its darts is seen any more", () => {
  const c = camera();
  expect(c.sees(3, T20)).toEqual(["T20"]);
  c.hidden(4);
  expect(c.sees(10, D3)).toEqual(["out", "aside"]);
  expect(c.sees(3, D3, S6)).toEqual(["S6"]);
});

it("counts the new dart as soon as one of the visit is seen, also a weak one", () => {
  const c = camera();
  c.sees(3, T20, S6);
  c.hidden(4);
  expect(c.sees(4, D3)).toEqual([]);
  expect(c.sees(1, D3, tip(121, 1, 0.35))).toEqual(["D3"]);
});

it("does the same after the picture stood still for a while, with the board in view before and after it", () => {
  for (const seconds of [4, 12]) {
    const c = camera();
    c.sees(3, T20);
    c.standsStill(seconds);
    expect(c.sees(10, D3)).toEqual(["out", "aside"]);
    expect(c.sees(3, D3, S6)).toEqual(["S6"]);

    const stillThere = camera();
    stillThere.sees(3, T20);
    stillThere.standsStill(seconds);
    expect(stillThere.sees(3, T20, D3)).toEqual(["D3"]);
  }
  // A slow phone isn't standing still.
  const slow = camera();
  slow.sees(3, T20);
  slow.standsStill(2);
  expect(slow.sees(3, D3)).toEqual(["D3"]);
});

it("doesn't take the darts of the next player for old after a Next, when it was hidden for less than 10 seconds", () => {
  const next = (seconds: number) => {
    const c = camera();
    c.sees(3, T20);
    c.tracker.visitOver();
    c.hidden(seconds);
    return c.sees(5, D3);
  };
  expect(next(5)).toEqual(["D3"]);
  // It can be from before the Next.
  expect(next(11)).toEqual(["aside"]);
});

describe("a new dart that it doesn't count", () => {
  /** Ann's dart is in the score, and somebody was in front of the board for a while. */
  const after = (seconds: number, ...darts: FrameDart[]) => {
    const c = camera();
    c.sees(3, ...darts);
    c.hidden(seconds);
    return c;
  };

  it("is told after the takeout, in the same look, because it is of the next turn", () => {
    const c = after(4, T20);
    expect(c.sees(4, D3)).toEqual([]);
    expect(c.sees(1, D3)).toEqual(["out", "aside"]);
    // Once, also when the next dart counts.
    expect(c.sees(20, D3)).toEqual([]);
    expect(c.sees(5, D3, S6)).toEqual(["S6"]);
  });

  it("isn't told when there is none, or when it is too weak to count", () => {
    expect(after(4, T20).sees(20)).toEqual(["out"]);
    expect(after(4, T20).sees(20, tip(0, 165, 0.25))).toEqual(["out"]);
    // Weak in one look, and clear after it.
    const c = after(11);
    expect(c.sees(1, tip(0, 165, 0.25))).toEqual([]);
    expect(c.sees(2, D3)).toEqual([]);
    expect(c.sees(1, D3)).toEqual(["aside"]);
  });

  it("has to be seen as often as one that counts, in a row", () => {
    const c = after(11);
    expect(c.sees(2, D3)).toEqual([]);
    expect(c.sees(1)).toEqual([]);
    expect(c.sees(2, D3)).toEqual([]);
    expect(c.sees(1, D3)).toEqual(["aside"]);
    // Only in the last look before the takeout.
    const late = after(4, T20);
    expect(late.sees(4)).toEqual([]);
    expect(late.sees(1, D3)).toEqual(["out"]);
    expect(late.sees(1, D3)).toEqual([]);
    expect(late.sees(1, D3)).toEqual(["aside"]);
  });

  it("isn't one that was in the board before, such as those of a turn that a person ended", () => {
    const c = camera();
    c.sees(3, T20, S6);
    c.tracker.visitOver();
    c.hidden(11);
    expect(c.sees(20, T20, S6)).toEqual([]);
    c.hidden(11);
    expect(c.sees(5, T20, S6, D3)).toEqual(["aside"]);
  });

  it("isn't print beside the numbers", () => {
    const LOGO = tip(130, 135);
    const c = camera();
    c.sees(12, LOGO);
    c.hidden(11);
    expect(c.sees(20, LOGO)).toEqual([]);
  });

  it("is over once the board is empty, and told again for another one", () => {
    const c = after(11);
    expect(c.sees(3, D3)).toEqual(["aside"]);
    expect(c.sees(4)).toEqual([]);
    expect(c.sees(10)).toEqual(["empty"]);
    c.hidden(11);
    expect(c.sees(3, S6)).toEqual(["aside"]);
    // Without an empty board in between too.
    c.hidden(11);
    expect(c.sees(5, S6, T20)).toEqual(["aside"]);
  });

  it("is nobody's question any more when a person ends the visit", () => {
    const c = after(11);
    expect(c.sees(2, D3)).toEqual([]);
    c.tracker.visitOver();
    expect(c.sees(10, D3)).toEqual([]);
    const told = after(11);
    told.sees(3, D3);
    told.tracker.visitOver();
    expect(told.sees(20)).toEqual([]);
  });

  it("isn't one of this turn that it counted already", () => {
    const c = after(0, T20);
    c.tracker.newIsOld();
    expect(c.sees(10, T20)).toEqual([]);
  });

  it("is told too when nobody looked for a while, by the frames that said nothing", () => {
    const c = after(0, T20);
    expect(c.sees(1, T20, D3)).toEqual([]);
    c.tracker.newIsOld();
    expect(c.sees(1, T20, D3)).toEqual([]);
    expect(c.sees(1, T20, D3)).toEqual(["aside"]);
  });
});

describe("a visit in which nothing counted", () => {
  it("sets aside the darts that were thrown in it, once", () => {
    const c = camera();
    expect(c.sees(4, T20)).toEqual(["T20"]);
    c.tracker.visitOver(true);
    expect(c.sees(1, T20)).toEqual(["aside"]);
    expect(c.sees(20, T20)).toEqual([]);
    c.tracker.visitOver(true);
    expect(c.sees(20, T20)).toEqual([]);
    expect(c.sees(5, T20, S6)).toEqual(["S6"]);
  });

  it("also one that it hadn't counted yet, and only when it is still there", () => {
    for (const looks of [1, 2]) {
      const c = camera();
      c.sees(looks, T20);
      c.tracker.visitOver(true);
      expect(c.sees(3 - looks, T20)).toEqual(["aside"]);
      const gone = camera();
      gone.sees(looks, T20);
      gone.tracker.visitOver(true);
      expect(gone.sees(20)).toEqual([]);
    }
    const out = camera();
    out.sees(4, T20);
    out.tracker.visitOver(true);
    expect(out.sees(20)).toEqual(["out"]);
  });

  it("not the darts of the visit before, which a person had ended", () => {
    const c = camera();
    c.sees(4, T20);
    c.tracker.visitOver();
    c.sees(4, T20);
    c.tracker.visitOver(true);
    expect(c.sees(20, T20)).toEqual([]);
  });
});
