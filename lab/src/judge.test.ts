import { polar } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import type { Picture, Seen, Turn } from "./format";
import { judge, pictureOf } from "./judge";
import { inPicture, NOTHING, picture, sees, thrown, tip, turn } from "./made-up";

const judged = (t: Turn, seen: Seen, more: Partial<Picture> = {}) => judge(t, { ...t.pictures[0]!, ...more }, seen);
const causes = (t: Turn, seen: Seen) => judged(t, seen).darts.map((d) => d.cause);

describe("a turn", () => {
  const three = turn("1", thrown("T20"), thrown("S5"), thrown("S1"));

  it("is right with the three darts, in any order", () => {
    const { right, exact, darts, extra } = judged(three, sees(tip("S1"), tip("T20", 0.8), tip("S5", 0.7)));
    expect({ right, exact, extra }).toEqual({ right: true, exact: true, extra: [] });
    expect(darts.map((d) => [d.cause, d.saw?.tip])).toEqual([
      [null, 1],
      [null, 2],
      [null, 0],
    ]);
  });

  it("isn't right with a dart that nobody threw", () => {
    const { right, exact, darts, extra } = judged(turn("1", thrown("T20")), sees(tip("S3", 0.8), tip("T20")));
    expect(darts[0]!.cause).toBeNull();
    expect({ right, exact, extra }).toEqual({ right: false, exact: false, extra: [0] });
  });

  it("is right when the board is empty and nothing is counted", () => {
    expect(judged(turn("1"), sees()).right).toBe(true);
    expect(judged(turn("1"), sees(tip("S3"))).right).toBe(false);
  });
});

describe("the cause", () => {
  it("is missed when nothing is counted near it, with what the model did see there", () => {
    const one = turn("1", thrown("S5"));
    expect(judged(one, sees()).darts[0]).toMatchObject({ cause: "missed", saw: null, uncounted: null });
    const weak = judged(one, sees(tip("S5", 0.2, 0, 15), tip("S5", 0.15, 0, 4))).darts[0]!;
    expect(weak).toMatchObject({ cause: "missed", saw: null, uncounted: { tip: 1 } });
    expect(weak.uncounted!.off).toBeCloseTo(4);
    expect(judged(one, sees(tip("S5", 0.2, 0, 21))).darts[0]!.uncounted).toBeNull();
  });

  it("is missed when the page leaves it out, and not when that is a second tip of a counted dart", () => {
    const { darts } = judged(turn("1", thrown("S6"), thrown("S6")), sees(tip("S6"), tip("S6", 0.6, 0, 8)));
    expect(darts.map((d) => [d.cause, d.uncounted?.tip])).toEqual([
      [null, undefined],
      ["missed", 1],
    ]);
  });

  it("is the wrong segment up to 20 mm away, and further away it is two mistakes", () => {
    // Below the treble is the single.
    const near = judged(turn("1", thrown("T20")), sees(tip("T20", 0.9, 0, 19.5)));
    expect(near).toMatchObject({ right: false, extra: [], darts: [{ cause: "wrong-segment", saw: { tip: 0 } }] });
    expect(near.darts[0]!.saw!.off).toBeCloseTo(19.5);
    const far = judged(turn("1", thrown("T20")), sees(tip("T20", 0.9, 0, 20.5)));
    expect(far).toMatchObject({ extra: [0], darts: [{ cause: "missed", saw: null }] });
  });

  it("is hidden when a person noted that, and only when the dart isn't right", () => {
    const hidden = turn("1", thrown("T20", { hidden: true }));
    expect(causes(hidden, sees())).toEqual(["hidden"]);
    expect(causes(hidden, sees(tip("T20", 0.9, 0, 12)))).toEqual(["hidden"]);
    expect(causes(hidden, sees(tip("T20")))).toEqual([null]);
  });

  it("is the board when the model didn't find it, also for a hidden tip", () => {
    const { right, darts, extra } = judged(turn("1", thrown("S20"), thrown("S5", { hidden: true })), NOTHING);
    expect({ right, extra }).toEqual({ right: false, extra: [] });
    expect(darts.map((d) => d.cause)).toEqual(["no-board", "no-board"]);
    // Without a board it can't have an empty one right.
    expect(judged(turn("1"), NOTHING).right).toBe(false);
  });
});

it("takes a doubtful dart as right in the other segment, but not strictly", () => {
  const doubtful = turn("1", thrown("T20", { or: ["S20"] }));
  const other = judged(doubtful, sees(tip("T20", 0.9, 0, 12)));
  expect(other).toMatchObject({ right: true, exact: false, darts: [{ cause: null, exact: false }] });
  expect(judged(doubtful, sees(tip("T20")))).toMatchObject({ right: true, exact: true, darts: [{ exact: true }] });
});

describe("two darts beside each other", () => {
  /** The second one is 14 mm to the right of the first. */
  const two = turn("1", thrown("S20"), thrown("S20", { place: { px: inPicture({ x: 14, y: tip("S20").boardY }) } }));
  const pairs = (...right: number[]) => {
    const { darts, extra } = judged(two, sees(...right.map((mm, i) => tip("S20", 0.9 - i / 10, mm))));
    return [darts.map((d) => d.saw?.tip), extra];
  };

  it("get as many tips as possible, also when that isn't the nearest one", () => {
    expect(pairs(6, -9)).toEqual([[1, 0], []]);
  });

  it("get the tips that are nearest in total", () => {
    expect(pairs(15, 1)).toEqual([[1, 0], []]);
    expect(pairs(12)).toEqual([[undefined, 0], []]);
  });
});

describe("the distance", () => {
  /** The model took the wires beside the real ones: everything is one number further. */
  const turned = [-9, 171, 261, 81].map((deg) => inPicture(polar(deg + 18, 170)));
  const wrongBoard: Seen = {
    boardFound: true,
    calibration: turned,
    tips: [{ ...tip("S20"), boardX: tip("S5").boardX, boardY: tip("S5").boardY, segment: "S5" }],
  };

  it("goes by the real board, so a wrong board isn't a missed dart", () => {
    const t = turn("1", thrown("S20"));
    const { darts, extra } = judged(t, wrongBoard, { board: sees().calibration });
    expect(extra).toEqual([]);
    expect(darts[0]).toMatchObject({ cause: "wrong-segment", saw: { off: 0 } });
  });

  it("is in mm of the real board, also when the model has the wrong size", () => {
    const half = sees().calibration.map(({ x, y }) => ({ x: (x + 400) / 2, y: (y + 400) / 2 }));
    const seen = { ...sees(tip("T20", 0.9, 0, 12)), calibration: half };
    const { darts } = judged(turn("1", thrown("T20")), seen, { board: sees().calibration });
    expect(darts[0]!.saw!.off).toBeCloseTo(12);
  });

  it("goes by the mm of the model when the score has the place in mm", () => {
    const t = turn("1", thrown("S20", { place: { mm: { x: tip("S20").boardX, y: tip("S20").boardY } } }));
    expect(judged(t, wrongBoard).darts[0]!.cause).toBe("missed");
    expect(judged(t, sees(tip("S20"))).darts[0]!.saw!.off).toBe(0);
  });
});

it("looks at the last picture with all darts in it", () => {
  const [first, all, later, after] = [
    picture("a", { shows: 1 }),
    picture("b", { shows: 3 }),
    picture("c", { shows: 3 }),
    picture("d", { shows: 0 }),
  ];
  const three = turn("1", thrown("T20"), thrown("S5"), thrown("S1"));
  expect(pictureOf({ ...three, pictures: [first, all, later, after] })).toBe(later);
  expect(pictureOf({ ...three, pictures: [first, after] })).toBeNull();
});
