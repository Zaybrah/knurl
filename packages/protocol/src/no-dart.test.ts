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

  it("makes no room in a visit that a person ended, for when that is undone", () => {
    const t = new TurnTracker();
    show(t, 12);
    show(t, 5, a, print, print2);
    const e = { ...b, confidence: 0.9 };
    expect(said(show(t, 5, e, a, print, print2))).toEqual([]);
    t.visitOver();
    t.noDart(at(d));
    t.visitBack();
    expect(said(show(t, 5, e, a, print, print2))).toEqual([]);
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

  describe("the place", () => {
    const false_ = (confidence = 0.4, dx = 0) => ({ ...tip(20 + dx, 60, "S17", confidence), segment: "S17" });
    /** Five looks a second. What is below 0.3 doesn't count, but the tracker gets it. */
    function marked() {
      const t = new TurnTracker();
      let now = 0;
      const looks = (n: number, ...tips: Tip[]) =>
        Array.from({ length: n }, () =>
          t.update(
            {
              boardFound: true,
              darts: tips.filter((x) => x.confidence >= 0.3),
              others: tips.filter((x) => x.confidence < 0.3),
            },
            (now += 200),
          ),
        ).flat();
      looks(5, false_());
      t.noDart(at(false_()));
      return { t, looks };
    }

    it("stays for as long as there is a trace of it, and a minute after that", () => {
      const { looks } = marked();
      looks(600, false_(0.12));
      expect(said(looks(5, false_()))).toEqual([]);
      looks(298);
      expect(said(looks(5, false_()))).toEqual([]);
      looks(300);
      expect(said(looks(5, false_()))).toEqual(["S17"]);
    });

    it("isn't kept by a trace of something else", () => {
      const { looks } = marked();
      looks(310, false_(0.2, 6));
      expect(said(looks(5, false_()))).toEqual(["S17"]);
    });

    it("counts a dart next to it, as weak as that is", () => {
      expect(said(marked().looks(5, false_(0.4, 6)))).toEqual(["S17"]);
      expect(said(marked().looks(5, false_(0.4, 4)))).toEqual([]);
      // Also with both in sight.
      expect(said(marked().looks(5, false_(0.35), false_(0.4, 4)))).toEqual(["S17"]);
    });

    it("counts a dart right there that is clearly surer", () => {
      expect(said(marked().looks(5, false_(0.51)))).toEqual(["S17"]);
      expect(said(marked().looks(20, false_(0.49)))).toEqual([]);
    });

    /** Somebody throws one elsewhere and takes it out, while this is in the marked place, and that after it. */
    const turn = (looks: ReturnType<typeof marked>["looks"], during: number, after = during) => {
      expect(said(looks(5, false_(during), a))).toEqual(["S20"]);
      expect(said(looks(10, false_(after)))).toEqual(["takeout"]);
    };

    it("goes along with something that slowly gets surer", () => {
      const { looks } = marked();
      for (let c = 0.45; c < 0.8; c += 0.05) turn(looks, c);
      expect(said(looks(5, false_(0.95)))).toEqual(["S17"]);
    });

    it("isn't pushed up by real darts that were left out there", () => {
      const { looks } = marked();
      // As weak as what was there, so somebody has to tap them in. After each turn only that is there again.
      for (let i = 0; i < 5; i++) turn(looks, 0.49, 0.4);
      expect(said(looks(5, false_(0.51)))).toEqual(["S17"]);
    });

    it("keeps what it knew when it is weaker or out of sight after a turn", () => {
      const { looks } = marked();
      expect(said(looks(5, false_(), a))).toEqual(["S20"]);
      expect(said(looks(10))).toEqual(["takeout"]);
      turn(looks, 0.4, 0.31);
      expect(said(looks(5, false_(0.49)))).toEqual([]);
    });

    it("doesn't go along with it during a turn", () => {
      const { looks } = marked();
      looks(5, false_(0.49));
      expect(said(looks(5, false_(0.55)))).toEqual(["S17"]);
    });

    it("leaves a counted dart beside it alone, also when that gets hard to see", () => {
      const { looks } = marked();
      const real = false_(0.8, 4);
      expect(said(looks(5, false_(), real))).toEqual(["S17"]);
      expect(said(looks(20, { ...real, confidence: 0.35 }))).toEqual([]);
      expect(said(looks(10, false_()))).toEqual(["takeout"]);
    });

    it("is forgotten when the phone was moved", () => {
      const { t, looks } = marked();
      t.moved();
      expect(said(looks(5, false_()))).toEqual(["S17"]);
    });

    it("is also marked by a camera that sees something there, when another one counted it", () => {
      const other = (...tips: Tip[]) => {
        const t = new TurnTracker();
        show(t, 5);
        Array.from({ length: 5 }, () => t.update({ boardFound: true, darts: [], others: tips }));
        t.noDart({ ...at(false_(), 4), confidence: 0.4 });
        return said(show(t, 5, false_()));
      };
      expect(other(false_(0.2))).toEqual([]);
      // It sees nothing there now, so what comes can be a dart.
      expect(other()).toEqual(["S17"]);
      expect(other(false_(0.2, -9))).toEqual(["S17"]);
    });

    it("is what this camera sees nearest to where the other one had it, and not too far away", () => {
      const other = (...then: Tip[]) => {
        const t = new TurnTracker();
        const others = [false_(0.2, 9), false_(0.2, 1), false_(0.2, -12)];
        Array.from({ length: 5 }, () => t.update({ boardFound: true, darts: [], others }));
        t.noDart({ ...at(false_()), confidence: 0.4 });
        return said(show(t, 5, ...then));
      };
      expect(other(false_(0.4, 1))).toEqual([]);
      expect(other(false_(0.4, 9))).toEqual(["S17"]);

      const t = new TurnTracker();
      Array.from({ length: 5 }, () => t.update({ boardFound: true, darts: [], others: [false_(0.2, -12)] }));
      t.noDart({ ...at(false_()), confidence: 0.4 });
      expect(said(show(t, 5, false_(0.4, -12)))).toEqual(["S17"]);
    });

    it("lies in the middle of where it was seen", () => {
      const t = new TurnTracker();
      show(t, 2, false_());
      // It counts where it was in the third look.
      expect(said(show(t, 1, false_(0.4, 4)))).toEqual(["S17"]);
      show(t, 5, false_());
      t.noDart(at(false_(), 4));
      expect(said(show(t, 5, false_(0.4, -3)))).toEqual([]);
    });

    it("doesn't take the place of a dart beside it after a Next", () => {
      for (const looks of [0, 5]) {
        const m = marked();
        // Also the weak looks of it aren't something that has to come out.
        m.looks(looks, false_(0.2));
        m.t.visitOver();
        m.looks(looks, false_(0.2));
        expect(said(m.looks(5, false_(0.2), false_(0.5, 8)))).toEqual(["S17"]);
      }
    });

    it("goes on when somebody has to say it again", () => {
      const { t, looks } = marked();
      expect(said(looks(5, false_(0.6)))).toEqual(["S17"]);
      t.noDart(at(false_()));
      expect(said(looks(5, false_(0.6)))).toEqual([]);
      expect(said(looks(5, false_(), false_(0.45, 4)))).toEqual(["S17"]);
    });

    it("isn't marked on a dart that this camera counted, or is about to count", () => {
      const real = false_(0.45, 5);
      const t = new TurnTracker();
      show(t, 5, a, real);
      // Another camera has something 16 mm from it, and a trace of this dart is all that is near.
      t.noDart(at(real, 16));
      expect(said(show(t, 10, a, real))).toEqual([]);
      expect(said(show(t, 5))).toEqual(["takeout"]);
      expect(said(show(t, 5, real))).toEqual(["S17"]);

      const soon = new TurnTracker();
      show(soon, 5);
      show(soon, 2, real);
      soon.noDart(at(real, 3));
      expect(said(show(soon, 3, real))).toEqual(["S17"]);
    });

    it("is marked in a visit that a person ended as well", () => {
      const t = new TurnTracker();
      show(t, 5, a);
      t.visitOver();
      Array.from({ length: 5 }, () => t.update({ boardFound: true, darts: [a], others: [false_(0.2)] }));
      t.noDart({ ...at(false_()), confidence: 0.4 });
      expect(said(show(t, 5, a, false_()))).toEqual([]);
    });
  });

  it("doesn't touch a visit that a person ended", () => {
    const t = new TurnTracker();
    show(t, 5, a);
    t.visitOver();
    t.noDart(at(a));
    expect(said(show(t, 5, a, b))).toEqual(["S15 new visit"]);
  });
});
