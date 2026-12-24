import { describe, expect, it } from "vitest";
import { TurnTracker, type DetectorEvent, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
const tip = (boardX: number, boardY: number, segment: string, confidence = 0.8): Tip => ({
  ...{ boardX, boardY, segment, confidence },
});
const [a, b, c] = [tip(-11, -117, "S20"), tip(60, 90, "S15"), tip(-41, -136, "S5")];
/** Something in the board that the model now and then takes for a dart. */
const wrong = tip(30, -99, "T1", 0.36);
const at = (t: Tip) => ({ x: t.boardX, y: t.boardY });

function camera(ms = 200) {
  const t = new TurnTracker();
  let time = 0;
  const say = (e: DetectorEvent) =>
    e.type === "dart"
      ? [e.dart.segment]
      : e.type === "letGo"
        ? [`let go, ${e.left} left`]
        : e.type === "unsure"
          ? [e.unsure ? "unsure" : "sure"]
          : e.type === "takeout"
            ? ["takeout"]
            : [];
  const look = (times: number, darts: Tip[] | null, others: Tip[] = []) =>
    Array.from({ length: times }, () =>
      t.update({ boardFound: darts !== null, darts: darts ?? [], others }, (time += ms)),
    )
      .flat()
      .flatMap(say);
  look(12, []);
  return { t, look };
}

describe("a dart that a person took back", () => {
  it("is let go once it is out of sight, so the next three count, also in the same place", () => {
    const { t, look } = camera();
    expect(look(5, [wrong])).toEqual(["T1"]);
    t.takenBack(at(wrong));
    expect(look(14, [])).toEqual(["unsure"]);
    expect(look(2, [])).toEqual(["let go, 0 left", "sure"]);
    const real = { ...wrong, confidence: 0.8 };
    expect(look(5, [real])).toEqual(["T1"]);
    expect(look(5, [real, b])).toEqual(["S15"]);
    expect(look(5, [real, b, c])).toEqual(["S5"]);
    expect(look(5, [])).toEqual(["takeout"]);
  });

  it("isn't counted again when it comes back about as weak, and doesn't keep the board from being empty", () => {
    const { t, look } = camera();
    look(5, [wrong]);
    t.takenBack(at(wrong));
    look(16, []);
    expect(look(10, [{ ...wrong, confidence: 0.42 }])).toEqual([]);
    expect(look(5, [wrong, a])).toEqual(["S20"]);
    expect(look(5, [wrong])).toEqual(["takeout"]);
  });

  it("frees that place when nothing at all was seen there for a while", () => {
    const { t, look } = camera();
    look(5, [wrong]);
    t.takenBack(at(wrong));
    look(16, []);
    // Too weak to count, but still there.
    look(400, [], [{ ...wrong, confidence: 0.15 }]);
    expect(look(5, [wrong])).toEqual([]);
    look(250, []);
    expect(look(5, [wrong])).toEqual([]);
    look(301, []);
    expect(look(5, [wrong])).toEqual(["T1"]);
  });

  it("stays known for as long as it is seen: a real dart that got a wrong score", () => {
    const { t, look } = camera();
    look(5, [a]);
    t.takenBack(at(a));
    expect(look(60, [a])).toEqual([]);
    expect(look(5, [a, b])).toEqual(["S15"]);
    expect(look(5, [a, b, c])).toEqual(["S5"]);
    expect(look(5, [])).toEqual(["takeout"]);
  });

  it("leaves a place where a dart was easy to see free for the next one", () => {
    const { t, look } = camera();
    look(5, [a, b]);
    t.takenBack(at(a));
    // Somebody pulls only that one out.
    expect(look(16, [b])).toEqual(["let go, 1 left"]);
    expect(look(5, [a, b])).toEqual(["S20"]);
  });

  it("only goes for the dart in that place, and not after the visit is over", () => {
    const { t, look } = camera();
    look(5, [wrong, b]);
    t.takenBack({ x: 0, y: 0 });
    expect(look(40, [b])).toEqual([]);
    t.takenBack(at(wrong));
    t.visitOver();
    expect(look(40, [b])).toEqual([]);
  });

  it("doubts again when only darts that are hard to see are left", () => {
    const { t, look } = camera();
    look(5, [a, wrong]);
    t.takenBack(at(a));
    expect(look(16, [wrong])).toEqual(["let go, 1 left"]);
    expect(look(20, [])).toEqual(["unsure"]);
  });
});

it("says for how long it hasn't seen the darts when it begins to doubt", () => {
  for (const ms of [100, 250, 670]) {
    const t = new TurnTracker();
    let time = 0;
    const look = (times: number, darts: Tip[]) =>
      Array.from({ length: times }, () => t.update({ boardFound: true, darts }, (time += ms))).flat();
    look(12, []);
    look(5, [wrong]);
    expect(look(5, [])).toEqual([{ type: "unsure", unsure: true, goneFor: 4 * ms }]);
  }
});
