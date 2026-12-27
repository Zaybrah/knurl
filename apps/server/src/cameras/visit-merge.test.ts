import { segmentAt } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import type { Sighting } from "./sighting";
import { errors, play, reportsOf, type Reading, type SimulatedCamera, type Thrown } from "./simulated";
import { RULES, mergeRules } from "./rules";
import { SETTLE_MS, VisitMerge } from "./visit-merge";

const countAll = mergeRules({});
const holdBursts = mergeRules({ holdBursts: true });
const holdWeak = mergeRules({ holdWeak: true });
const oneEach = mergeRules({ oneEach: true });
const chosen = RULES;
const everything = mergeRules({ holdBursts: true, holdWeak: true, oneEach: true });

const seen = (x: number, y: number, at: number, confidence = 0.9): Sighting => ({
  segment: segmentAt(x, y),
  x,
  y,
  confidence,
  at,
});
/** Whether another camera is watching. */
const others = { othersWatching: true };
const alone = { othersWatching: false };
const at = (darts: readonly { x?: number; y?: number }[]) => darts.map((d) => [d.x, d.y]);

const good: Reading = { dx: 0, dy: 0, confidence: 0.9 };
const camera = (id: string, readings: Reading[], more: Partial<SimulatedCamera> = {}): SimulatedCamera => ({
  id,
  frameMs: 100,
  delayMs: 50,
  readings,
  ...more,
});
/** Far apart: T20, S5 (outer), D3. */
const visit: Thrown[] = [
  { x: 0, y: -102, at: 0 },
  { x: -43, y: -126, at: 3000 },
  { x: 0, y: 165, at: 6000 },
];
const run = (cameras: SimulatedCamera[], thrown = visit, rules = everything) =>
  play(
    cameras,
    cameras.flatMap((c) => reportsOf(c, thrown, 9000)),
    rules,
  );
const right = { missed: 0, extra: 0, wrong: 0 };

/** Every order of the items. */
const orders = <T>(items: T[]): T[][] =>
  items.length < 2 ? [items] : items.flatMap((x, i) => orders(items.toSpliced(i, 1)).map((rest) => [x, ...rest]));

describe("one camera", () => {
  it("counts everything it reports at once, whatever the rule would say", () => {
    const m = new VisitMerge(everything);
    expect(m.report("a", seen(0, -102, 0), alone).changes).toHaveLength(1);
    expect(m.report("a", seen(4, -102, 10, 0.3), alone).changes).toHaveLength(1);
    expect(m.report("a", seen(60, 60, 20, 0.3), alone).changes).toHaveLength(1);
    expect(m.report("a", seen(-60, 60, 30), alone)).toEqual({ changes: [], outcome: "late" });
    expect(m.darts).toHaveLength(3);
  });
});

describe("the same dart from several cameras", () => {
  it("counts it once, at the first report, and keeps the first reading", () => {
    const m = new VisitMerge(countAll);
    const first = seen(1.8, -102.4, 0);
    expect(m.report("a", first, others)).toEqual({ changes: [{ type: "add", dart: first }], outcome: "counted" });
    expect(m.report("b", seen(3.6, -101.5, 300), others)).toEqual({ changes: [], outcome: "merged" });
    expect(m.report("c", seen(0, -104, 5000), others)).toEqual({ changes: [], outcome: "merged" });
    expect(m.darts).toEqual([first]);
  });

  it.each([0, 500, 1500, 5000])("counts a whole visit once when the second camera lags %i ms", (lag) => {
    const { score } = run([camera("a", [good, good, good]), camera("b", [good, good, good], { delayMs: 50 + lag })]);
    expect(errors(score, visit)).toEqual(right);
  });

  it("counts a whole visit once with four cameras of different speeds", () => {
    const off = (dx: number, dy: number): Reading[] => [0, 1, 2].map(() => ({ dx, dy, confidence: 0.85 }));
    const { score } = run([
      camera("a", off(1, 1)),
      camera("b", off(-2, 1), { frameMs: 350 }),
      camera("c", off(3, -2), { frameMs: 700, delayMs: 400 }),
      camera("d", off(-1, -3), { delayMs: 900 }),
    ]);
    expect(errors(score, visit)).toEqual(right);
  });
});

describe("darts close together", () => {
  it.each([4, 6, 9, 12])("counts two darts %i mm apart as two, in every order of arrival", (mm) => {
    const reports = [
      { camera: "a", sighting: seen(0, 0, 0) },
      { camera: "a", sighting: seen(mm, 0, 3000) },
      { camera: "b", sighting: seen(1.5, 1, 0) },
      { camera: "b", sighting: seen(mm + 1, -1, 3000) },
    ];
    for (const order of orders(reports)) {
      const m = new VisitMerge(everything);
      order.forEach((r, i) => m.report(r.camera, { ...r.sighting, at: i * 2000 }, others));
      expect(m.darts, order.map((r) => `${r.camera}${r.sighting.x}`).join(" ")).toHaveLength(2);
      expect(m.heldDarts).toHaveLength(0);
    }
  });

  // TurnTracker keeps back a new tip below 0.65 within 10 mm of a counted dart: often a false one, sometimes not.
  it("counts a close dart that one camera's tracker keeps back and the other one is sure of", () => {
    const pair: Thrown[] = [
      { x: 0, y: -102, at: 0 },
      { x: 7, y: -102, at: 3000 },
      { x: 0, y: 165, at: 6000 },
    ];
    const weak: Reading = { dx: 0.5, dy: 0, confidence: 0.55 };
    const a = camera("a", [good, weak, good]);
    const b = camera("b", [good, { dx: -1, dy: 1, confidence: 0.75 }, good]);
    expect(errors(run([a]).score, pair).missed).toBe(1);
    const two = play(
      [a, b],
      [a, b].flatMap((c) => reportsOf(c, pair, 9000)),
      everything,
    );
    expect(errors(two.score, pair)).toEqual(right);
    expect(two.merge.heldDarts).toHaveLength(0);
  });

  it("moves an early pairing when a better one appears", () => {
    const m = new VisitMerge(countAll);
    m.report("a", seen(0, 0, 0), others);
    // b missed the first dart: its first report is the second one, which a hasn't reported yet.
    expect(m.report("b", seen(9, 0, 3000), others).outcome).toBe("merged");
    m.report("a", seen(8, 0, 3400), others);
    expect(at(m.darts)).toEqual([
      [0, 0],
      [8, 0],
    ]);
    // Now b sees the first one after all: still two darts.
    expect(m.report("b", seen(0, 1, 6000), others).outcome).toBe("merged");
    expect(m.darts).toHaveLength(2);
  });
});

describe("a dart only one camera sees", () => {
  it("counts a dart hidden from the other camera, at once", () => {
    const a = camera("a", [good, null, good]);
    const b = camera("b", [good, good, null]);
    const { score, merge } = run([a, b]);
    expect(errors(score, visit)).toEqual(right);
    expect(merge.heldDarts).toHaveLength(0);
  });

  it("holds a false tip that comes with a dart, and never counts it", () => {
    const flight = { x: -20, y: -110, confidence: 0.7, from: 0, to: 9000 };
    const cameras = [camera("a", [good, good, good], { falseTips: [flight] }), camera("b", [good, good, good])];
    expect(errors(run(cameras, visit, countAll).score, visit).extra).toBe(1);
    const { score, merge } = run(cameras);
    expect(errors(score.slice(0, 2), visit.slice(0, 2))).toEqual(right);
    expect(at(merge.heldDarts.map((h) => h.dart))).toContainEqual([-20, -110]);
  });

  it("holds a weak false tip that comes alone, near a counted dart", () => {
    const flight = { x: -20, y: -110, confidence: 0.5, from: 1500, to: 2500 };
    const cameras = [camera("a", [good, good, good], { falseTips: [flight] }), camera("b", [good, good, good])];
    expect(run(cameras, visit, holdBursts).merge.darts).toContainEqual(expect.objectContaining({ x: -20 }));
    expect(run(cameras, visit, holdWeak).merge.darts).not.toContainEqual(expect.objectContaining({ x: -20 }));
  });

  it("swaps when the other camera confirms the held dart and not the first one", () => {
    const m = new VisitMerge(holdBursts);
    m.report("a", seen(-30, -110, 0), others);
    const real = seen(0, -102, 50);
    expect(m.report("a", real, others).outcome).toBe("held");
    expect(m.report("b", seen(1, -102, 400), others).changes).toEqual([{ type: "replace", index: 0, dart: real }]);
    expect(at(m.darts)).toEqual([[0, -102]]);
    expect(at(m.heldDarts.map((h) => h.dart))).toEqual([[-30, -110]]);
  });

  it("no longer swaps once the first dart has settled, and counts both", () => {
    const m = new VisitMerge(holdBursts);
    m.report("a", seen(-30, -110, 0), others);
    m.report("a", seen(0, -102, 50), others);
    expect(m.report("b", seen(1, -102, SETTLE_MS + 1), others).changes).toMatchObject([
      { type: "add", dart: { x: 0 } },
    ]);
    expect(m.darts).toHaveLength(2);
  });

  it("counts two real darts thrown quickly as soon as the other camera has both", () => {
    const quick: Thrown[] = [
      { x: 0, y: -102, at: 0 },
      { x: 60, y: 60, at: 700 },
    ];
    const cameras = [camera("a", [good, good]), camera("b", [good, good], { delayMs: 400 })];
    const { score } = play(
      cameras,
      cameras.flatMap((c) => reportsOf(c, quick, 3000)),
      holdBursts,
    );
    expect(errors(score, quick)).toEqual(right);
  });

  it("holds nothing while no other camera is watching", () => {
    const a = camera("a", [good, good, good]);
    const b = camera("b", [good, good, good], { blind: [{ from: 0, to: 9000 }] });
    const m = run([a, b], visit, everything);
    expect(errors(m.score, visit)).toEqual(right);
  });
});

describe("holding weak darts", () => {
  it("holds one that came alone, and counts it when another camera confirms it", () => {
    const m = new VisitMerge(holdWeak);
    const weak = seen(0, -102, 0, 0.5);
    expect(m.report("a", weak, others)).toEqual({ changes: [], outcome: "held" });
    expect(m.heldDarts).toEqual([{ dart: weak, reason: "unconfirmed" }]);
    // Even when the second camera isn't sure either.
    expect(m.report("b", seen(2, -102, 5000, 0.4), others)).toEqual({
      changes: [{ type: "add", dart: weak }],
      outcome: "counted",
    });
  });

  it("counts a weak dart at once when no other camera is watching, or without a confidence", () => {
    const m = new VisitMerge(holdWeak);
    expect(m.report("a", seen(0, -102, 0, 0.4), alone).outcome).toBe("counted");
    const { confidence: _, ...plain } = seen(60, 60, 3000);
    expect(m.report("a", plain, others).outcome).toBe("counted");
  });
});

describe("one new dart each, 15 to 30 mm apart", () => {
  it("counts one, at the more confident reading, in either order", () => {
    const real = seen(0, -102, 0, 0.9);
    const wrongSpot = seen(20, -102, 400, 0.7);
    const a = new VisitMerge(oneEach);
    a.report("right", real, others);
    expect(a.report("left", wrongSpot, others)).toEqual({ changes: [], outcome: "merged" });
    expect(a.darts).toEqual([real]);

    const b = new VisitMerge(oneEach);
    b.report("left", { ...wrongSpot, at: 0 }, others);
    const late = { ...real, at: 400 };
    expect(b.report("right", late, others).changes).toEqual([{ type: "replace", index: 0, dart: late }]);
    expect(b.darts).toEqual([late]);
  });

  it("counts both once one camera reports both", () => {
    const m = new VisitMerge(oneEach);
    m.report("a", seen(0, -102, 0), others);
    m.report("b", seen(20, -102, 400), others);
    expect(m.darts).toHaveLength(1);
    expect(m.report("a", seen(21, -101, 3000), others).changes).toHaveLength(1);
    expect(m.darts).toHaveLength(2);
    expect(m.heldDarts).toHaveLength(0);
  });

  it("lets a third camera decide which of the two is right", () => {
    const m = new VisitMerge(oneEach);
    m.report("a", seen(0, -102, 0, 0.8), others);
    m.report("b", seen(20, -102, 400, 0.7), others);
    m.report("c", seen(21, -102, 600, 0.9), others);
    expect(at(m.darts)).toEqual([[20, -102]]);
  });

  it("counts both when they are further apart, seconds apart, or one camera saw more at that moment", () => {
    const count = (...reports: [string, Sighting][]) => {
      const m = new VisitMerge(oneEach);
      for (const [c, s] of reports) m.report(c, s, others);
      return m.darts.length;
    };
    expect(count(["a", seen(0, 0, 0)], ["b", seen(31, 0, 400)])).toBe(2);
    expect(count(["a", seen(0, 0, 0)], ["b", seen(20, 0, SETTLE_MS + 1)])).toBe(2);
    expect(count(["a", seen(0, 0, 0)], ["b", seen(0, 90, 300)], ["b", seen(20, 0, 400)])).toBe(3);
  });

  it("counts one when both readings are weak and would be held on their own", () => {
    const m = new VisitMerge(everything);
    m.report("a", seen(0, -102, 0, 0.6), others);
    expect(m.report("b", seen(20, -102, 400, 0.5), others).changes).toHaveLength(1);
    expect(at(m.darts)).toEqual([[0, -102]]);
  });
});

describe("the 2 seconds in which a camera may change a dart", () => {
  it("are over for a third camera that reports a minute later", () => {
    const m = new VisitMerge(chosen);
    m.report("a", seen(0, 0, 0, 0.8), others);
    m.report("b", seen(20, 0, 400, 0.7), others);
    expect(m.report("c", seen(21, 0, 60_000), others)).toEqual({ changes: [], outcome: "merged" });
    expect(at(m.darts)).toEqual([[0, 0]]);
  });

  it("don't start again after a change", () => {
    const m = new VisitMerge(chosen);
    m.report("a", seen(0, 0, 0, 0.5), others);
    // More confident, so it takes over; the dart has been in the score since 0.
    expect(m.report("b", seen(20, 0, 1500, 0.7), others).changes).toMatchObject([{ type: "replace" }]);
    expect(m.report("c", seen(0, 1, 2500, 0.9), others).changes).toEqual([]);
    expect(at(m.darts)).toEqual([[20, 0]]);
  });

  it.each([2, 3])("hold for %i cameras whatever the order and timing of their reports", (cameras) => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let changes = 0;
    for (let visit = 0; visit < 5000; visit++) {
      const m = new VisitMerge(chosen);
      const darts = [0, 1, 2].map(() => ({ x: random() * 60, y: random() * 60 }));
      const reports = Array.from({ length: cameras }, (_, c) => darts.map((d) => ({ c, d })))
        .flat()
        .map((r) => ({ ...r, order: random() }))
        .sort((a, b) => a.order - b.order);
      const since: number[] = [];
      let now = 0;
      for (const { c, d } of reports) {
        now += random() * 1500;
        const off = () => (random() - 0.5) * (random() < 0.2 ? 50 : 6);
        const result = m.report(`${c}`, seen(d.x + off(), d.y + off(), now, 0.3 + random() * 0.7), others);
        for (const change of result.changes) {
          if (change.type === "add") since.push(now);
          else {
            changes++;
            expect(now - since[change.index]!).toBeLessThanOrEqual(SETTLE_MS);
          }
        }
      }
    }
    expect(changes).toBeGreaterThan(100);
  });
});
describe("joining late and dropping out", () => {
  it("counts nothing twice when a camera first sees the board with darts in it", () => {
    const late = camera("b", [good, good, good], { blind: [{ from: 0, to: 4500 }] });
    const { score, merge } = run([camera("a", [good, good, good]), late]);
    expect(errors(score, visit)).toEqual(right);
    expect(merge.heldDarts).toHaveLength(0);
  });

  it("carries on with one camera when the other drops out", () => {
    const { score } = run([
      camera("a", [good, good, good], { blind: [{ from: 1000, to: 9000 }] }),
      camera("b", [good, good, good]),
    ]);
    expect(errors(score, visit)).toEqual(right);
  });
});

describe("limits", () => {
  it("never counts more than three darts, and holds the fourth", () => {
    const m = new VisitMerge(countAll);
    [0, 1, 2].forEach((i) => m.report("a", seen(i * 40, 0, i * 3000), others));
    expect(m.report("b", seen(0, 100, 9000), others)).toEqual({ changes: [], outcome: "held" });
    expect(m.report("c", seen(0, 101, 9100), others)).toEqual({ changes: [], outcome: "held" });
    expect(m.darts).toHaveLength(3);
  });

  it("stays quick when 16 clients send as much as they can", () => {
    const m = new VisitMerge(countAll);
    const start = performance.now();
    for (let i = 0; i < 320; i++) m.report(`c${i % 16}`, seen((i % 7) * 2, (i % 5) * 2, i), others);
    expect(m.darts).toHaveLength(3);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("times that say nothing, and doubles", () => {
  it("only replaces a dart that was reported at the same moment, not one from a queue that arrived then", () => {
    const m = new VisitMerge(RULES);
    const others = { othersWatching: true };
    m.report("a", { segment: "T20", x: 0, y: -102, at: 1000, queued: true }, others);
    m.report("a", { segment: "D3", x: 0, y: 165, at: 1200 }, others);
    const landed = { segment: "S11", x: -130, y: 0, at: 1300 } as const;
    expect(m.report("a", landed, others).outcome).toBe("held");
    expect(m.report("b", { ...landed, at: 1500 }, others).changes).toEqual([
      { type: "replace", index: 1, dart: landed },
    ]);
  });

  it.each<[string, (m: VisitMerge) => void]>([
    [
      "another camera reported",
      (m) => void m.report("b", { segment: "D3", x: 0, y: 165, at: 2000 }, { othersWatching: true }),
    ],
    ["someone tapped", (m) => m.tapped({ segment: "D3", x: 0, y: 165 })],
  ])("doesn't take a queued dart for its own from before a restart because of one that %s", (_, other) => {
    const m = new VisitMerge(RULES);
    m.align([{ segment: "T20", x: 0, y: -102 }]);
    other(m);
    // Its second dart. The first one is the T20, so this is another one close to it.
    const second = { segment: "T20", x: 9, y: -102, at: 9000, queued: true } as const;
    expect(m.report("a", second, { othersWatching: false, visit: 1, dart: 2, named: true }).outcome).toBe("counted");
  });

  it("keeps a dart out that someone took back, also when it was near one the camera sees again", () => {
    const m = new VisitMerge(RULES);
    const others = { othersWatching: true };
    m.report("a", { segment: "T20", x: 0, y: -102, at: 1000 }, others);
    m.report("b", { segment: "T20", x: 0, y: -102, at: 1100 }, others);
    m.boardIsEmpty();
    const near = { segment: "T20", x: 9, y: -102 } as const;
    expect(m.report("reloaded", { ...near, at: 5000 }, { othersWatching: false }).outcome).toBe("counted");
    m.undoLast();
    // Another camera is a bit later with it. Much later, it is a new dart.
    expect(m.report("b", { ...near, at: 6000 }, others)).toEqual({ changes: [], outcome: "merged" });
    expect(m.report("a", { ...near, at: 9000 }, others).outcome).toBe("counted");
  });
});

describe("something that a person said was never a dart", () => {
  /** Camera a saw it, 0.4 sure, and somebody took it out. */
  const removed = () => {
    const m = new VisitMerge(chosen);
    m.report("a", seen(0, -100, 0, 0.4), others);
    m.takenOut(0);
    expect(m.darts).toEqual([]);
    return m;
  };

  it("doesn't come back when another camera sees it as well, about as surely", () => {
    expect(removed().report("b", seen(3, -98, 5000, 0.49), others)).toEqual({ changes: [], outcome: "merged" });
    // A detector that gives no confidence: nobody knows.
    const { confidence: _, ...unsaid } = seen(3, -98, 5000);
    expect(removed().report("b", unsaid, others).changes).toEqual([]);
    const m = new VisitMerge(chosen);
    m.report("a", unsaid, others);
    m.takenOut(0);
    expect(m.report("b", seen(3, -98, 9000, 0.99), others).changes).toEqual([]);
  });

  it("doesn't keep out a real dart that only the other camera sees there", () => {
    const m = removed();
    expect(m.report("b", seen(3, -98, 5000, 0.5), others).outcome).toBe("counted");
    expect(m.report("a", seen(60, 60, 9000), others).outcome).toBe("counted");
    expect(m.report("b", seen(60, 60, 9100), others).outcome).toBe("merged");
    expect(m.darts).toHaveLength(2);
  });

  it("stays what it was for a camera that had seen it better before that", () => {
    const m = new VisitMerge(chosen);
    m.report("a", seen(0, -100, 0, 0.4), others);
    m.report("b", seen(2, -100, 300, 0.7), others);
    m.takenOut(0);
    expect(m.report("b", seen(60, 60, 9000), others).outcome).toBe("counted");
    expect(m.darts).toHaveLength(1);
  });
});

describe("a dart next to a wire, which cameras read differently", () => {
  /** By its distance from the wire between T20 and T1, as in sighting.test.ts. */
  const wire = (mm: number, at: number, confidence = 0.9) => {
    const angle = Math.PI / 20;
    return seen(
      ...([102 * Math.sin(angle) + mm * Math.cos(angle), -102 * Math.cos(angle) + mm * Math.sin(angle)] as const),
      at,
      confidence,
    );
  };
  const segments = (m: VisitMerge) => m.darts.map((d) => d.segment).join(" ");

  it("goes to the segment of their average, as a change of the dart that counted", () => {
    const m = new VisitMerge(chosen);
    m.report("a", wire(-1, 0), others);
    expect(segments(m)).toBe("T20");
    const { changes, outcome } = m.report("b", wire(3, 400), others);
    expect(outcome).toBe("counted");
    expect(changes).toMatchObject([{ type: "replace", index: 0, dart: { segment: "T1" } }]);
    // A third one can turn it again.
    expect(m.report("c", wire(-5, 900), others).changes).toMatchObject([{ index: 0, dart: { segment: "T20" } }]);
    expect(m.darts).toHaveLength(1);
  });

  it("changes nothing when it stays in the same segment", () => {
    const m = new VisitMerge(chosen);
    const first = wire(-3, 0);
    m.report("a", first, others);
    expect(m.report("b", wire(1, 400), others)).toEqual({ changes: [], outcome: "merged" });
    expect(m.darts).toEqual([first]);
  });

  it("stays as it is after 2 seconds, however many cameras say otherwise", () => {
    const m = new VisitMerge(chosen);
    m.report("a", wire(-1, 0), others);
    expect(m.report("b", wire(6, SETTLE_MS + 1), others).changes).toEqual([]);
    expect(m.report("c", wire(6, SETTLE_MS + 2), others).changes).toEqual([]);
    expect(segments(m)).toBe("T20");
    const just = new VisitMerge(chosen);
    just.report("a", wire(-1, 0), others);
    just.report("b", wire(6, SETTLE_MS), others);
    expect(segments(just)).toBe("T1");
  });

  it("stays as a person made it", () => {
    const tapped = new VisitMerge(chosen);
    tapped.tapped(wire(-1, 0));
    tapped.report("a", wire(-1, 100), others);
    tapped.report("b", wire(3, 200), others);
    expect(segments(tapped)).toBe("T20");
    const corrected = new VisitMerge(chosen);
    corrected.report("a", wire(3, 0), others);
    corrected.corrected(0, { segment: "T20" });
    corrected.report("b", wire(3, 100), others);
    expect(segments(corrected)).toBe("T20");
  });

  it("doesn't listen to a camera that may mean the dart next to it, until that one has reported both", () => {
    const m = new VisitMerge(chosen);
    // Two darts, 9 mm apart, on both sides of the wire.
    m.report("a", wire(-1, 0), others);
    m.report("a", wire(8, 1500), others);
    expect(segments(m)).toBe("T20 T1");
    // Between the two: it can be either. With the nearest one it would make two of T1.
    expect(m.report("b", wire(3, 1600), others).changes).toEqual([]);
    expect(segments(m)).toBe("T20 T1");
    m.report("b", wire(-4, 1700), others);
    expect(segments(m)).toBe("T20 T1");
  });

  it("stays as it was counted when only another camera is sure to mean it", () => {
    const m = new VisitMerge(chosen);
    m.report("a", wire(-3, 0), others);
    m.report("b", wire(1, 100), others);
    // A second dart: from now on the first camera can have meant that one.
    m.report("b", wire(9, 1500), others);
    expect(segments(m)).toBe("T20 T1");
  });

  it("leaves out what a camera saw while it was offline, and one that says the same twice", () => {
    const m = new VisitMerge(chosen);
    m.report("a", wire(-1, 0), others);
    m.report("b", { ...wire(3, 100), queued: true }, others);
    expect(segments(m)).toBe("T20");
    // One camera in two of its visits has one say: with two it would be the 1.
    const again = new VisitMerge(chosen);
    again.report("a", wire(-3, 0), { ...others, visit: 0 });
    again.report("b", wire(2, 100), { ...others, visit: 0 });
    again.report("b", wire(2, 200), { ...others, visit: 1 });
    expect(segments(again)).toBe("T20");
  });

  it("ends the same in every order in which three cameras report", () => {
    const readings = { a: -1, b: 3, c: 2 };
    for (const order of orders(Object.entries(readings))) {
      const m = new VisitMerge(chosen);
      order.forEach(([camera, mm], i) => m.report(camera, wire(mm, i * 300), others));
      expect(segments(m), order.map(([c]) => c).join("")).toBe("T1");
    }
  });
});
