import { describe, expect, it } from "vitest";
import { TurnTracker, type DetectorEvent, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
const tip = (boardX: number, boardY: number, segment: string, confidence = 0.8): Tip => ({
  ...{ boardX, boardY, segment, confidence },
});
const [a, b, c] = [tip(-11, -117, "S20"), tip(60, 90, "S15"), tip(-41, -136, "S5")];
const weak = (t: Tip, confidence = 0.36): Tip => ({ ...t, confidence });

/** Looks at the board, `ms` apart. Gives what it says, without its status. */
function camera(ms = 180) {
  const t = new TurnTracker();
  let at = 0;
  const say = (e: DetectorEvent) =>
    e.type === "dart"
      ? [`${e.dart.segment}${e.newVisit ? " new visit" : ""}`]
      : e.type === "takeout"
        ? [e.covered ? "takeout, covered" : "takeout"]
        : e.type === "unsure"
          ? [e.unsure ? "unsure" : "sure"]
          : [];
  const look = (times: number, darts: Tip[] | null, others: Tip[] = []) =>
    Array.from({ length: times }, () =>
      t.update({ boardFound: darts !== null, darts: darts ?? [], others }, (at += ms)),
    )
      .flat()
      .flatMap(say);
  look(12, []);
  return { t, look, /** Somebody stands in front of the board. */ covered: (times: number) => look(times, null) };
}

describe("TurnTracker with a dart that is hard to see", () => {
  it("keeps the turn when that dart drops out of sight and nobody was in front of the board", () => {
    const { look } = camera();
    expect(look(5, [weak(a)])).toEqual(["S20"]);
    expect(look(4, [])).toEqual([]);
    expect(look(60, [])).toEqual(["unsure"]);
    expect(look(3, [weak(a)])).toEqual(["sure"]);
    // The rest of the visit is still this player's.
    expect(look(5, [weak(a), b])).toEqual(["S15"]);
    expect(look(5, [weak(a), b, c])).toEqual(["S5"]);
    expect(look(5, [])).toEqual(["takeout"]);
  });

  it("goes on with the visit when the next dart lands while the first one is out of sight", () => {
    const { look } = camera();
    look(5, [weak(a)]);
    look(8, []);
    expect(look(5, [b])).toEqual(["sure", "S15"]);
    // That one is easy to see, so the turn ends as always.
    expect(look(5, [])).toEqual(["takeout"]);
  });

  it("ends the turn when somebody was in front of the board, also on a slow phone", () => {
    for (const [ms, times] of [
      [100, 6],
      [180, 3],
      [670, 1],
    ] as const) {
      const { look, covered } = camera(ms);
      look(5, [weak(a), weak(b)]);
      covered(times);
      expect(look(4, []), `${ms} ms`).toEqual([]);
      expect(look(1, []), `${ms} ms`).toEqual(["takeout, covered"]);
      expect(look(5, [c]), `${ms} ms`).toEqual(["S5"]);
    }
  });

  it("ends it as well when somebody comes later", () => {
    const { look, covered } = camera();
    look(5, [weak(a)]);
    expect(look(30, [])).toEqual(["unsure"]);
    covered(8);
    expect(look(4, [])).toEqual([]);
    expect(look(1, [])).toEqual(["sure", "takeout, covered"]);
  });

  it("doesn't take a missed look for somebody, nor someone who was there before the dart was last seen", () => {
    const missed = camera();
    missed.look(5, [weak(a)]);
    missed.covered(1);
    expect(missed.look(30, [])).toEqual(["unsure"]);
    const passer = camera();
    passer.look(5, [weak(a)]);
    passer.covered(12);
    expect(passer.look(3, [weak(a)])).toEqual([]);
    expect(passer.look(30, [])).toEqual(["unsure"]);
  });

  it("ends the turn as fast as before when one of the darts was easy to see", () => {
    for (const darts of [[a], [weak(a), b], [a, weak(b), weak(c)]]) {
      const { look } = camera();
      look(8, darts);
      expect(look(4, [])).toEqual([]);
      expect(look(1, [])).toEqual(["takeout"]);
    }
  });

  it("makes up one dart at most on an empty board where a tip comes and goes, and ends no turn", () => {
    const { look } = camera();
    const said: string[] = [];
    for (let i = 0; i < 40; i++) said.push(...look(4, [weak(a, 0.34)]), ...look(9 + (i % 7), []));
    expect(said.filter((s) => !/^(un)?sure$/.test(s))).toEqual(["S20"]);
  });

  it("starts a new visit after Next, with nothing left to ask", () => {
    const { t, look } = camera();
    look(5, [weak(a)]);
    expect(look(20, [])).toEqual(["unsure"]);
    t.visitOver();
    expect(look(20, [])).toEqual(["takeout"]);
    expect(look(5, [weak(b)])).toEqual(["S15"]);
    const again = camera();
    again.look(5, [weak(a)]);
    again.look(20, []);
    again.t.visitOver();
    expect(again.look(3, [b])).toEqual(["S15 new visit"]);
  });

  it("asks again when Next is undone", () => {
    const { t, look } = camera();
    look(5, [weak(a)]);
    look(20, []);
    t.visitOver();
    look(2, []);
    t.visitBack();
    expect(look(20, [])).toEqual(["unsure"]);
  });
});

describe("TurnTracker with print that comes and goes", () => {
  /** Too weak to count, and not there in the first looks. */
  const print = [tip(-172, -25, "MISS", 0.24), tip(-77, 162, "MISS", 0.23)];

  it("counts a dart in the same place again after a quick Next", () => {
    const { t, look } = camera();
    const flicker = (times: number, ...darts: Tip[]) =>
      Array.from({ length: times }, (_, i) => look(1, darts, i % 4 === 0 ? [print[(i / 4) % 2]!] : [])).flat();
    flicker(24);
    // The board was empty until 2 seconds before.
    expect(flicker(12, a)).toEqual(["S20"]);
    t.visitOver();
    flicker(11, a);
    expect(flicker(22)).toEqual(["takeout"]);
    expect(flicker(5, a)).toEqual(["S20"]);
  });

  it("still doesn't give a dart beside the ring to the next player that it saw half of the time, or well once", () => {
    const beside = tip(120, -150, "MISS", 0.32);
    const half = camera();
    half.look(5, [a]);
    for (let i = 0; i < 12; i++) half.look(1, i % 2 ? [a] : [a, beside]);
    half.t.visitOver();
    expect(half.look(8, [a, beside])).toEqual([]);
    const once = camera();
    once.look(12, [a]);
    once.look(1, [a, { ...beside, confidence: 0.6 }]);
    once.look(6, [a]);
    once.t.visitOver();
    expect(once.look(8, [a, beside])).toEqual([]);
  });

  it("keeps a weak tip inside the ring as old: it can be a dart behind another one", () => {
    const { t, look } = camera();
    look(12, [a]);
    look(1, [a], [weak(b, 0.15)]);
    look(8, [a]);
    t.visitOver();
    look(4, [a]);
    expect(look(8, [b])).toEqual([]);
  });
});

it("says for how long it hasn't seen the darts when it begins to doubt", () => {
  for (const ms of [100, 250, 670]) {
    const t = new TurnTracker();
    let time = 0;
    const look = (times: number, darts: Tip[]) =>
      Array.from({ length: times }, () => t.update({ boardFound: true, darts }, (time += ms))).flat();
    look(12, []);
    look(5, [weak(a)]);
    expect(look(5, [])).toEqual([{ type: "unsure", unsure: true, goneFor: 4 * ms }]);
  }
});
