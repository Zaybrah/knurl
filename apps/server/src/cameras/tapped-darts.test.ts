/**
 * Darts that a person entered because no camera had seen them. When a camera sees one after all, it may not count again,
 * also when the camera reads it on the other side of a wire. And a real second dart beside it has to count.
 *
 * The normal test run plays a small part. For the full table:
 *   VISITS=20000 pnpm --filter @knurl/server exec vitest run tapped-darts
 */
import { segmentAt, type Dart, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { RULES } from "./rules";
import type { Sighting } from "./sighting";
import { VisitMerge } from "./visit-merge";

const seen = (x: number, y: number, at: number): Sighting => ({ segment: segmentAt(x, y), x, y, confidence: 0.8, at });
const alone = { othersWatching: false, visit: 1, named: true };
const others = { ...alone, othersWatching: true };
const segments = (m: VisitMerge) => m.darts.map((d) => d.segment).join(" ");
const entered = (dart: Dart) => {
  const m = new VisitMerge(RULES);
  m.tapped(dart);
  return m;
};
/** On both sides of the wire between 3 and 19, 1.8 mm apart. */
const [S3, S19] = [
  [-5.5, 39.8],
  [-6.7, 41.1],
] as const;
const tap = { segment: "S3" as const, x: S3[0], y: S3[1] };

describe("a dart that a person tapped", () => {
  for (const [name, options] of Object.entries({ alone, others }))
    it(`counts once when a camera sees it across the wire, and stays as it was tapped: ${name}`, () => {
      const m = entered(tap);
      expect(m.report("a", seen(...S19, 5000), options)).toEqual({ changes: [], outcome: "merged" });
      if (options === others) m.report("b", seen(...S19, 5100), options);
      expect(m.darts).toEqual([tap]);
      // With two darts there one is new, however close it is.
      m.report("a", seen(S19[0] - 3, S19[1] + 1, 9000), options);
      if (options === others) m.report("b", seen(S19[0] - 3, S19[1] + 1, 9100), options);
      expect(segments(m)).toBe("S3 S19");
    });

  it("is the one that fits best, when another one was taken for it first", () => {
    for (const options of [alone, others])
      for (const wait of [1500, 8000]) {
        const m = entered(tap);
        m.report("a", seen(...S19, 1000), options);
        expect(segments(m)).toBe("S3");
        // The score had S3 already. What comes in is the other one.
        const { changes } = m.report("a", seen(S3[0] + 4, S3[1], 1000 + wait), options);
        expect(changes).toMatchObject([{ type: "add", dart: { segment: "S19" } }]);
        expect(segments(m)).toBe("S3 S19");
      }
  });

  it("isn't one that a camera sees further away: 20 mm in the same segment, 9 across a wire", () => {
    const counts = (dart: Dart, x: number, y: number) => {
      const m = entered(dart);
      m.report("a", seen(x, y, 1000), alone);
      return m.darts.length;
    };
    const inS20 = { segment: "S20" as const, x: 0, y: -125 };
    expect([19, 21].map((mm) => counts(inS20, 0, -125 - mm))).toEqual([1, 2]);
    // Across the treble's wire.
    const onWire = { segment: "S20" as const, x: 0, y: -108 };
    expect([8.5, 9.5].map((mm) => counts(onWire, 0, -108 + mm))).toEqual([1, 2]);
  });

  it("is one that a camera had seen and that didn't count, also across the wire", () => {
    const m = new VisitMerge(RULES);
    m.report("a", seen(60, 90, 0), others);
    // At the same moment, so it waits for another camera.
    expect(m.report("a", seen(...S19, 100), others).outcome).toBe("held");
    m.tapped(tap);
    m.report("b", seen(...S19, 3000), others);
    m.report("b", seen(60, 90, 3100), others);
    expect(segments(m).split(" ").slice(1)).toEqual(["S3"]);
  });

  it("doesn't take the next dart with it when somebody takes it out of the score", () => {
    const m = entered(tap);
    m.report("a", seen(...S19, 1000), alone);
    m.undoLast();
    m.report("a", seen(S3[0] + 1, S3[1], 6000), alone);
    expect(m.darts).toMatchObject([{ x: S3[0] + 1 }]);
  });
});

it("doesn't take a neighbour for a dart that was typed: that can be anywhere", () => {
  const m = entered({ segment: "S3" });
  m.report("a", seen(...S19, 1000), alone);
  expect(segments(m)).toBe("S3 S19");
  // Nor from a detector that gives no places.
  const without = entered(tap);
  without.report("a", { segment: "S19", at: 1000 }, alone);
  expect(segments(without)).toBe("S3 S19");
});

function random(seed: number) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}
const AIMS = [
  [0, -103],
  [16, -101],
  [-32, 98],
  [0, 0],
  [-157, 51],
] as const;

/**
 * Of a dart that a person entered, in percent: how often it counts twice when the camera sees it after all, and how often a
 * real second dart is missed when the camera never sees the first. `finger`: how far people tap from the dart, but in the
 * right segment, or null when they type it. `spread`: how far darts are apart. `off`: how far the camera is off. All are
 * standard deviations in mm.
 */
function bothSides(finger: number | null, spread: number, off: number, visits: number) {
  const normal = random(7);
  const count = { twice: 0, missed: 0 };
  for (let i = 0; i < visits; i++) {
    const [x, y] = AIMS[i % AIMS.length]!;
    const dart = () => ({ x: x + normal() * spread, y: y + normal() * spread });
    const first = dart();
    let second = dart();
    while (Math.hypot(second.x - first.x, second.y - first.y) < 4) second = dart();
    const segment: Segment = segmentAt(first.x, first.y);
    let at = first;
    if (finger !== null)
      do at = { x: first.x + normal() * finger, y: first.y + normal() * finger };
      while (segmentAt(at.x, at.y) !== segment);
    const counted = (d: { x: number; y: number }) => {
      const m = entered({ segment, ...(finger !== null && at) });
      m.report("a", seen(d.x + normal() * off, d.y + normal() * off, 2000), alone);
      return m.darts.length;
    };
    if (counted(first) > 1) count.twice++;
    if (counted(second) < 2) count.missed++;
  }
  return { twice: (100 * count.twice) / visits, missed: (100 * count.missed) / visits };
}

it("counts fewer darts twice than when only the segment mattered, and misses no more real ones", () => {
  const visits = Number(process.env.VISITS ?? 2000);
  /** As it was: any dart in the same segment within 25 mm. For a camera that is 1.5 mm off, and 3 mm. */
  const before = [
    { finger: 3, spread: 12, twice: [11.3, 21.8], missed: 23.2 },
    { finger: 3, spread: 25, twice: [8.5, 16.3], missed: 9.1 },
    { finger: 8, spread: 12, twice: [11.6, 22.2], missed: 22.1 },
    { finger: 8, spread: 25, twice: [8.7, 16.9], missed: 9.0 },
    { finger: null, spread: 12, twice: [11.4, 22.1], missed: 30.5 },
    { finger: null, spread: 25, twice: [8.3, 16.4], missed: 21.3 },
  ];
  for (const { finger, spread, twice, missed } of before) {
    const now = [1.5, 3].map((off) => bothSides(finger, spread, off, visits));
    if (process.env.VISITS) {
      const how = finger === null ? "typed" : `tapped ${finger} mm off`;
      const text = now.map((n) => `twice ${n.twice.toFixed(1)}, missed ${n.missed.toFixed(1)}`).join(" | ");
      console.log(`${how}, darts ${spread} mm apart: ${text}`);
    }
    // Give or take what chance does.
    expect(now[0]!.missed).toBeLessThan(missed + 2.5);
    if (finger !== null) now.forEach((n, i) => expect(n.twice).toBeLessThan(twice[i]! * 0.85));
  }
});
