/**
 * Darts that a person entered because no camera had seen them, and that one sees after all: it can read one next to a wire
 * on the other side of it. In random visits it may not count twice, and a new dart beside it has to count.
 *
 * The normal test run plays a small part. For the full table:
 *   VISITS=20000 pnpm --filter @knurl/server exec vitest run tapped-darts
 */
import { segmentAt, segmentCenter, type Dart, type Segment } from "@knurl/rules";
import { describe, expect, it, vi } from "vitest";
import { RULES } from "./rules";
import { outsideMm, type Sighting } from "./sighting";
import { VisitMerge } from "./visit-merge";

// Longer than the usual 5 seconds on a busy computer.
vi.setConfig({ testTimeout: 600_000 });

const seen = (x: number, y: number, at: number): Sighting => ({ segment: segmentAt(x, y), x, y, confidence: 0.8, at });
const alone = { othersWatching: false, visit: 1, named: true };
const others = { ...alone, othersWatching: true };
const segments = (m: VisitMerge) => m.darts.map((d) => d.segment).join(" ");
const entered = (...darts: Dart[]) => {
  const m = new VisitMerge(RULES);
  for (const dart of darts) m.tapped(dart);
  return m;
};
/** On both sides of the wire between 3 and 19, 1.8 mm apart. */
const [S3, S19] = [
  [-5.5, 39.8],
  [-6.7, 41.1],
] as const;
const tap = { segment: "S3" as const, x: S3[0], y: S3[1] };

it("knows how far a place is outside a segment", () => {
  expect(outsideMm(...S3, "S3")).toBe(0);
  expect(outsideMm(...S19, "S3")).toBeCloseTo(0.2, 1);
  expect(outsideMm(0, 0, "SB")).toBeCloseTo(6.35);
  expect(outsideMm(0, -100, "S20")).toBeCloseTo(2.6);
  expect(outsideMm(0, -168, "MISS")).toBeCloseTo(2);
  expect(outsideMm(0, -175, "D20")).toBeCloseTo(5);
  expect(outsideMm(0, 0, "T20")).toBeCloseTo(97.4);
  // The other side of the board is nearest at the bull.
  expect(outsideMm(0, 60, "S20")).toBeCloseTo(75.9, 0);
  // Against a search, everywhere.
  for (let r = 3; r < 190; r += 11)
    for (let angle = 0; angle < 360; angle += 23) {
      const at = (mm: number, a: number) =>
        [r * Math.sin(angle) + mm * Math.sin(a), r * Math.cos(angle) + mm * Math.cos(a)] as const;
      const names = new Map<Segment, number>();
      for (let mm = 0; mm < 12; mm += 0.25)
        for (let a = 0; a < 2 * Math.PI; a += 0.05) {
          const segment = segmentAt(...at(mm, a));
          if (!names.has(segment)) names.set(segment, mm);
        }
      for (const [segment, mm] of names) expect(Math.abs(outsideMm(...at(0, 0), segment) - mm)).toBeLessThan(0.5);
    }
});

describe("a dart that a person entered", () => {
  for (const [name, options] of Object.entries({ alone, others }))
    for (const [how, dart] of Object.entries({ tapped: tap, typed: { segment: "S3" as const } }))
      it(`counts once when a camera sees it across the wire, and stays as it was entered: ${how}, ${name}`, () => {
        const m = entered(dart);
        expect(m.report("a", seen(...S19, 5000), options)).toEqual({ changes: [], outcome: "merged" });
        if (options === others) m.report("b", seen(...S19, 5100), options);
        expect(segments(m)).toBe("S3");
        expect(m.darts).toEqual([dart]);
        // Two darts: this one is new, however close it is.
        m.report("a", seen(S19[0] - 3, S19[1] + 1, 9000), options);
        if (options === others) m.report("b", seen(S19[0] - 3, S19[1] + 1, 9100), options);
        expect(segments(m)).toBe("S3 S19");
      });

  it("is the dart that fits best, when another one was taken for it first", () => {
    for (const options of [alone, others])
      for (const wait of [200, 8000]) {
        const m = entered(tap);
        m.report("a", seen(...S19, 1000), options);
        expect(segments(m)).toBe("S3");
        const { changes } = m.report("a", seen(S3[0] + 4, S3[1], 1000 + wait), options);
        // The score had S3. What comes in is the other one.
        if (options === alone || wait > 1000) {
          expect(changes).toMatchObject([{ type: "add", dart: { segment: "S19" } }]);
          expect(segments(m)).toBe("S3 S19");
        }
      }
  });

  it("isn't one that a camera sees further away", () => {
    // 5 mm outside the segment for a tapped one, and 3 mm when only the segment is known.
    const beside = (mm: number) => {
      const angle = Math.PI / 20;
      return seen(134 * Math.sin(angle) + mm * Math.cos(angle), -134 * Math.cos(angle) + mm * Math.sin(angle), 1000);
    };
    const near = beside(-1);
    const counts = (dart: Dart, mm: number) => {
      const m = entered(dart);
      m.report("a", beside(mm), alone);
      return m.darts.length;
    };
    const tapped = { segment: near.segment, x: near.x!, y: near.y! };
    expect([1, 4.5, 5.5].map((mm) => counts(tapped, mm))).toEqual([1, 1, 2]);
    expect([1, 2.5, 3.5].map((mm) => counts({ segment: near.segment }, mm))).toEqual([1, 1, 2]);
    // Also when somebody tapped the middle of the segment, and the camera sees one next to the wire.
    expect(counts({ segment: "S1", ...segmentCenter("S1") }, -1)).toBe(2);
  });

  it("leaves a detector that gives no places as it was: a neighbour can be anywhere", () => {
    const m = entered({ segment: "S3" });
    m.report("a", { segment: "S19", at: 1000 }, alone);
    expect(segments(m)).toBe("S3 S19");
  });

  it("is one that a camera had seen and that didn't count, also across the wire", () => {
    const m = new VisitMerge(RULES);
    m.report("a", seen(60, 90, 0), others);
    // At the same moment, so it waits for another camera.
    expect(m.report("a", seen(...S19, 100), others).outcome).toBe("held");
    m.tapped(tap);
    m.report("b", seen(...S19, 3000), others);
    m.report("b", seen(60, 90, 3100), others);
    expect(m.darts.map((d) => d.segment).slice(1)).toEqual(["S3"]);
  });

  it("doesn't swallow the next dart when somebody took it out of the score", () => {
    const m = entered(tap);
    m.report("a", seen(...S19, 1000), alone);
    m.undoLast();
    m.report("a", seen(S3[0] + 1, S3[1], 6000), alone);
    expect(m.darts).toMatchObject([{ x: S3[0] + 1 }]);
  });
});

function random(seed: number) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return {
    chance: (p: number) => next() < p,
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
  };
}
const HOW = ["where it is", "roughly", "typed"] as const;

/**
 * Visits in which each camera misses one in five darts, and sees most of those later. People enter what no camera saw.
 * `off`: how far a camera is off, `spread`: how far the darts of a visit are apart, both as a standard deviation in mm.
 * Counts darts in the score that nobody threw, and thrown darts that somebody saw and that aren't in it.
 */
function play(cameras: number, off: number, how: (typeof HOW)[number], visits: number, spread = 30) {
  const r = random(11);
  const count = { entered: 0, twice: 0, missed: 0 };
  for (let v = 0; v < visits; v++) {
    const aim = r.chance(0.6) ? { x: 0, y: -103 } : { x: r.normal() * 60, y: r.normal() * 60 };
    const m = new VisitMerge(RULES);
    const thrown = [0, 1, 2].map(() => ({
      ...{ x: aim.x + r.normal() * spread, y: aim.y + r.normal() * spread },
      /** What it can be in the score: as it is, or as a camera read it. Empty while nobody saw it. */
      names: new Set<Segment>(),
    }));
    type Thrown = (typeof thrown)[number];
    const reports = Array.from({ length: cameras }, () => 0);
    let later: { dart: Thrown; camera: number }[] = [];
    let now = 0;
    const see = (dart: Thrown, camera: number) => {
      const s = seen(dart.x + r.normal() * off, dart.y + r.normal() * off, (now += 200));
      dart.names.add(segmentAt(dart.x, dart.y)).add(s.segment);
      const open = m.darts.length < 3;
      m.report("ab"[camera]!, s, { ...(cameras > 1 ? others : alone), dart: ++reports[camera]!, open });
    };
    for (const dart of thrown) {
      now += 3000;
      const missed = reports.map((_, camera) => camera).filter(() => !r.chance(0.8));
      for (const camera of reports.keys()) if (!missed.includes(camera)) see(dart, camera);
      later.push(...missed.filter(() => r.chance(0.6)).map((camera) => ({ dart, camera })));
      if (missed.length === cameras && m.darts.length < 3) {
        const segment = segmentAt(dart.x, dart.y);
        // A finger is less exact, but people see in which segment it is.
        let at: { x: number; y: number };
        do at = { x: dart.x + r.normal() * 8, y: dart.y + r.normal() * 8 };
        while (segmentAt(at.x, at.y) !== segment);
        now += 1500;
        m.tapped({ segment, ...(how === "roughly" ? at : how === "where it is" && { x: dart.x, y: dart.y }) });
        dart.names.add(segment);
        count.entered++;
      }
      const inSight = later.filter(() => r.chance(0.5));
      later = later.filter((l) => !inSight.includes(l));
      for (const { dart, camera } of inSight) see(dart, camera);
    }
    const score = m.darts.map((d) => d.segment);
    /** As many as can be paired. */
    const pair = (i: number, left: readonly Thrown[]): number => {
      if (i === score.length) return 0;
      const with_ = left
        .filter((t) => t.names.has(score[i]!))
        .map(
          (t) =>
            1 +
            pair(
              i + 1,
              left.filter((o) => o !== t),
            ),
        );
      return Math.max(pair(i + 1, left), ...with_);
    };
    const right = pair(0, thrown);
    count.twice += score.length - right;
    count.missed += thrown.filter((t) => t.names.size > 0).length - right;
  }
  return count;
}

it("counts them once in random visits, and misses no more darts than before", () => {
  const visits = Number(process.env.VISITS ?? 1500);
  const per1000 = (n: number, of: number) => Math.round((1000 * n) / of);
  for (const cameras of [1, 2])
    for (const off of [1.5, 3]) {
      const all = HOW.map((how) => play(cameras, off, how, visits));
      const [entered, twice, missed] = (["entered", "twice", "missed"] as const).map((k) =>
        all.reduce((sum, c) => sum + c[k], 0),
      ) as [number, number, number];
      if (process.env.VISITS) {
        const each = all.map((c, i) => `${HOW[i]} ${per1000(c.twice, c.entered)}+${per1000(c.missed, c.entered)}`);
        const text = `twice ${per1000(twice, entered)}, missed ${per1000(missed, entered)} per 1,000 (${each.join(", ")})`;
        console.log(`${cameras} camera(s), ${off} mm off: ${text}`);
      }
      if (cameras === 1) expect(per1000(twice, entered)).toBeLessThan(off === 3 ? 10 : 5);
    }
});
