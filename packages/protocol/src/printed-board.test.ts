import { polar, segmentAt } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { TurnTracker, type FrameResult } from "./detector";

type Tip = FrameResult["darts"][number];
/** A tip `r` mm from the bull, `deg` degrees clockwise from the 20. */
const at = (deg: number, r: number, confidence = 0.8): Tip => {
  const { x, y } = polar(deg, r);
  return { boardX: x, boardY: y, segment: segmentAt(x, y), confidence };
};
const show = (t: TurnTracker, frames: number, ...darts: Tip[]) =>
  Array.from({ length: frames }, () => t.update({ boardFound: true, darts })).flat();
const counted = (events: ReturnType<TurnTracker["update"]>) =>
  events.flatMap((e) => (e.type === "dart" ? [e.dart.segment] : e.type === "takeout" ? ["takeout"] : []));

/** Measured on a Winmau Blade 6: the logos below 8 and 16, and the one near 15. */
const logos = [at(239, 182, 0.64), at(223, 184, 0.6), at(120, 194, 0.55)];
const [t20, s5, d16] = [at(0, 103), at(-18, 140), at(234, 166)];
const visit = (t: TurnTracker, darts: Tip[], always: Tip[] = []) => [
  ...darts.flatMap((_, i) => counted(show(t, 5, ...always, ...darts.slice(0, i + 1)))),
  ...counted(show(t, 5, ...always)),
];

describe("TurnTracker with print outside the double ring that looks like darts", () => {
  it("counts the darts and passes the turn, visit after visit", () => {
    const t = new TurnTracker();
    expect(counted(show(t, 30, ...logos))).toEqual([]);
    for (let i = 0; i < 3; i++) {
      expect(visit(t, [t20, s5, d16], logos)).toEqual(["T20", "S5", "D16", "takeout"]);
      show(t, 20, ...logos);
    }
  });

  it("counts a miss in a new place as soon as the board is empty again, also on a slow phone", () => {
    const t = new TurnTracker();
    show(t, 12, ...logos);
    visit(t, [t20], logos);
    expect(counted(show(t, 3, ...logos, at(60, 185)))).toEqual(["MISS"]);
  });

  it("takes a miss for print only in the first 10 frames", () => {
    const t = new TurnTracker();
    show(t, 9);
    expect(counted(show(t, 5, at(60, 185)))).toEqual([]);
    const later = new TurnTracker();
    show(later, 10);
    expect(counted(show(later, 5, at(60, 185)))).toEqual(["MISS"]);
  });

  it("still waits for a dart that is left inside the ring", () => {
    const t = new TurnTracker();
    show(t, 12, ...logos);
    visit(t, [t20], logos);
    show(t, 5, t20, s5, ...logos);
    expect(counted(show(t, 30, s5, ...logos))).toEqual([]);
    expect(counted(show(t, 5, ...logos))).toEqual(["takeout"]);
  });

  it("knows print that is only seen now and then", () => {
    const t = new TurnTracker();
    let n = 7;
    const chance = (p: number) => (n = (n * 48271) % 2147483647) / 2147483647 < p;
    const some = (p: number, ...darts: Tip[]) =>
      Array.from({ length: 300 }, () => show(t, 1, ...darts, ...logos.filter(() => chance(p)))).flat();
    for (const p of [0.05, 0.2, 0.5, 0.8, 0.05]) {
      expect(counted(some(p))).toEqual([]);
      expect(counted(some(p, t20))).toEqual(["T20"]);
      expect(counted(some(p, t20, d16))).toEqual(["D16"]);
      expect(counted(some(p))).toEqual(["takeout"]);
    }
  });

  it("knows print that is too faint to see while there are darts in the board at the start", () => {
    const t = new TurnTracker();
    expect(counted(show(t, 30, t20, s5))).toEqual(["T20", "S5"]);
    expect(counted(show(t, 5, ...logos))).toEqual(["takeout"]);
    expect(counted(show(t, 30, ...logos))).toEqual([]);
    expect(visit(t, [t20, s5, d16], logos)).toEqual(["T20", "S5", "D16", "takeout"]);
  });

  it("gets over print that it sees for the first time later on, after one visit", () => {
    for (const some of [logos.slice(0, 1), logos.slice(0, 2), logos]) {
      const t = new TurnTracker();
      show(t, 12);
      const misses = some.map(() => "MISS");
      const darts = ["T20", "S5", "D16"].slice(0, 3 - some.length);
      expect(counted(show(t, 30, ...some))).toEqual(misses);
      expect(visit(t, [t20, s5, d16], some)).toEqual([...darts, "takeout"]);
      expect(visit(t, [t20, s5, d16], some)).toEqual(["T20", "S5", "D16", "takeout"]);
    }
  });

  it("still counts darts outside the ring as misses, so a visit with only misses ends by itself", () => {
    for (const always of [[], logos]) {
      const t = new TurnTracker();
      show(t, 12, ...always);
      for (let i = 0; i < 2; i++) {
        expect(visit(t, [at(90, 172), at(60, 185), at(300, 220)], always)).toEqual(["MISS", "MISS", "MISS", "takeout"]);
        show(t, 12, ...always);
      }
    }
  });

  it("counts a miss that is lost for a moment before it counts, and ends the turn", () => {
    const t = new TurnTracker();
    show(t, 12);
    for (let i = 0; i < 2; i++) {
      show(t, 2, at(60, 185));
      show(t, 1);
      expect(counted(show(t, 3, at(60, 185)))).toEqual(["MISS"]);
      expect(counted(show(t, 5))).toEqual(["takeout"]);
    }
  });

  it("ends turns with only misses that the model doesn't see all the time", () => {
    let n = 11;
    const chance = (p: number) => (n = (n * 48271) % 2147483647) / 2147483647 < p;
    const between = (a: number, b: number) => a + ((n = (n * 48271) % 2147483647) / 2147483647) * (b - a);
    for (const p of [0.85, 0.7]) {
      const t = new TurnTracker();
      show(t, 12);
      let open = 0;
      for (let turn = 0; turn < 300; turn++) {
        const misses = [0, 1, 2].map(() => at(between(0, 360), between(175, 215)));
        const events = misses.flatMap((_, i) =>
          Array.from({ length: 25 }, () => show(t, 1, ...misses.slice(0, i + 1).filter(() => chance(p)))).flat(),
        );
        if (!counted([...events, ...show(t, 12)]).includes("takeout")) open++;
      }
      expect(open).toBe(0);
    }
  });

  it("counts a double next to a logo, and sees it come out", () => {
    for (const r of [161, 165, 169.9]) {
      const t = new TurnTracker();
      const logo = at(234, 174, 0.7);
      show(t, 12, logo);
      expect(counted(show(t, 3, at(234, r), logo))).toEqual(["D16"]);
      expect(counted(show(t, 30, at(234, r), logo))).toEqual([]);
      // Seen in place of the logo, a little less far out than the logo.
      expect(counted(show(t, 30, at(234, r + 0.2)))).toEqual([]);
      expect(counted(show(t, 5, logo))).toEqual(["takeout"]);
    }
  });

  it("holds the turn while a counted double is measured outside the ring", () => {
    const t = new TurnTracker();
    show(t, 12);
    expect(counted(show(t, 3, at(234, 168)))).toEqual(["D16"]);
    expect(counted(show(t, 30, at(234, 175)))).toEqual([]);
    expect(counted(show(t, 5))).toEqual(["takeout"]);
    // That was the dart, and not something that belongs to the board.
    show(t, 12);
    expect(counted(show(t, 3, at(234, 175)))).toEqual(["MISS"]);
  });

  it("doesn't let print take the place of a weaker dart", () => {
    const t = new TurnTracker();
    show(t, 12, ...logos);
    const weak = [at(0, 103, 0.35), at(90, 140, 0.4), at(180, 60, 0.33)];
    expect(counted(show(t, 5, ...logos, ...weak))).toHaveLength(3);
    // Without print it stays at the three strongest, as many as a visit has.
    const other = new TurnTracker();
    show(other, 12);
    expect(counted(show(other, 5, t20, s5, d16, at(90, 60, 0.5)))).toEqual(["T20", "S5", "D16"]);
  });

  it("never takes something inside the ring for print", () => {
    const t = new TurnTracker();
    expect(counted(show(t, 3, t20, d16))).toEqual(["T20", "D16"]);
  });
});
