/**
 * Thousands of random visits with one and two cameras, to compare the rules in rules.ts. The error rates come
 * from model 0.1.0 on the DeepDarts photos, taken by one camera; that two cameras err independently, how
 * often darts hide each other and when extra tips appear are assumptions, so those are varied.
 *
 * The normal test run plays a small part. For the full table (under a minute):
 *   VISITS=6000 pnpm --filter @knurl/server exec vitest run random-run
 */
import { segmentAt } from "@knurl/rules";
import { expect, it, vi } from "vitest";
import { mergeRules, type MergeRules } from "./rules";
import { gapMm, type Sighting } from "./sighting";
import {
  errors,
  pairUp,
  play,
  reportsOf,
  type FalseTip,
  type Reading,
  type Report,
  type SimulatedCamera,
  type Thrown,
} from "./simulated";

const RULES: Record<string, MergeRules> = {
  "count everything": mergeRules({}),
  "1 second": mergeRules({ holdBursts: true }),
  weak: mergeRules({ holdWeak: true }),
  "one each": mergeRules({ oneEach: true }),
  "1 second + weak": mergeRules({ holdBursts: true, holdWeak: true }),
  "1 second + one each": mergeRules({ holdBursts: true, oneEach: true }),
  "weak + one each": mergeRules({ holdWeak: true, oneEach: true }),
  "all three": mergeRules({ holdBursts: true, holdWeak: true, oneEach: true }),
  "in use: 1 second + one each + combine": mergeRules({ holdBursts: true, oneEach: true, combine: true }),
};

interface Mix {
  /**
   * When extra tips appear: as a dart lands, or on their own at any moment (then they come and go).
   * "often" is alone, three times as many: live video may show more of them than photos do.
   */
  extras: "together" | "alone" | "often";
  /** Chance that another dart hides a dart from one camera (never the first one). */
  hidden: number;
  /** Chance that a camera reads the tip 10 to 28 mm further up the dart, so away from the camera. */
  wrongSpot: number;
}

/** Extra tips per landed dart, and darts not found at all, per camera. */
const EXTRA_RATE = 0.075;
const MISS_RATE = 0.025;
const CLOSE_MISS_RATE = 0.15;
/** Confidence and distance by quantile (0, 5, 25, 50, 75, 95 and 100%). */
const REAL = [0.3, 0.58, 0.8, 0.87, 0.92, 0.95, 0.98];
const CLOSE = [0.33, 0.4, 0.53, 0.64, 0.78, 0.89, 0.93];
const WRONG_SPOT = [0.3, 0.31, 0.42, 0.53, 0.66, 0.8, 0.9];
const EXTRA = [0.3, 0.31, 0.38, 0.47, 0.6, 0.72, 0.86];
const EXTRA_MM = [4, 6, 11, 17, 25, 40, 60];

function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + next() * (hi - lo);
  return {
    chance: (p: number) => next() < p,
    between,
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
    quantile: (q: number[]) => {
      const at = [0, 0.05, 0.25, 0.5, 0.75, 0.95, 1];
      const u = next();
      const i = at.findIndex((p, k) => u <= at[k + 1]! || k === at.length - 2);
      return q[i]! + ((u - at[i]!) / (at[i + 1]! - at[i]!)) * (q[i + 1]! - q[i]!);
    },
  };
}
type Random = ReturnType<typeof random>;

const nearWire = (x: number, y: number) =>
  [0, 1, 2, 3, 4, 5, 6, 7].some((k) => {
    const a = (k * Math.PI) / 4;
    return segmentAt(x + 1.5 * Math.cos(a), y + 1.5 * Math.sin(a)) !== segmentAt(x, y);
  });

function throwVisit(r: Random): Thrown[] {
  const angle = r.between(0, 2 * Math.PI);
  const radius = 150 * Math.sqrt(r.between(0, 1));
  let at = 500;
  return [0, 1, 2].map(() => {
    let x: number;
    let y: number;
    do {
      // Spread so that about 8% of the visits have two darts within 10 mm, as in the test photos.
      x = radius * Math.cos(angle) + r.normal() * 30;
      y = radius * Math.sin(angle) + r.normal() * 30;
      // In the photos only 7 to 9% are within 1.5 mm of a wire, a third of what chance would give.
    } while (nearWire(x, y) && r.chance(0.7));
    const dart = { x, y, at };
    at += r.between(1500, 5000);
    return dart;
  });
}
/** A camera on the left (side -1) or right (side 1). */
function watch(r: Random, side: -1 | 1, darts: Thrown[], mix: Mix, until: number): SimulatedCamera {
  const falseTips: FalseTip[] = [];
  /** On the dart, but above the board: seen from the side, that lies away from the camera. */
  const upTheDart = (mm: number) => {
    const angle = r.normal() * 0.4;
    return { x: -side * mm * Math.cos(angle), y: mm * Math.sin(angle) };
  };
  const readings = darts.map((d, i): Reading => {
    const close = darts.slice(0, i).some((o) => Math.hypot(o.x - d.x, o.y - d.y) <= 10);
    let missed = r.chance(close ? CLOSE_MISS_RATE : MISS_RATE - 0.015) || (i > 0 && r.chance(mix.hidden));
    if (r.chance(mix.extras === "often" ? 3 * EXTRA_RATE : EXTRA_RATE)) {
      const together = mix.extras === "together";
      const from = together ? d.at : r.between(d.at, until);
      const on = i > 0 && r.chance(together ? 0.4 : 0.5) ? darts[i - 1]! : d;
      const offset = upTheDart(r.quantile(EXTRA_MM));
      const next = darts[i + 1]?.at ?? until;
      const to = together ? (r.chance(0.4) ? until : next) : from + r.between(300, 3000);
      falseTips.push({ x: on.x + offset.x, y: on.y + offset.y, confidence: r.quantile(EXTRA), from, to });
      // In a quarter to nearly half of the photos with a new extra tip, the new dart itself was not found.
      if (together && r.chance(0.25)) missed = true;
    }
    if (missed) return null;
    if (r.chance(mix.wrongSpot)) {
      const offset = upTheDart(r.between(10, 28));
      return { dx: offset.x, dy: offset.y, confidence: r.quantile(WRONG_SPOT) };
    }
    const spread = r.chance(0.08) ? 2.2 : 0.9;
    return {
      dx: r.normal() * spread * 1.3,
      dy: r.normal() * spread,
      confidence: r.quantile(close ? CLOSE : REAL),
    };
  });
  const frameMs = r.between(120, 500);
  return { id: side < 0 ? "left" : "right", frameMs, delayMs: r.between(30, 250), readings, falseTips };
}

/** Why a dart that was thrown is not in the score. */
const CAUSES = {
  unseen: "No camera saw it",
  notSent: "Seen, but not sent by the phone",
  full: "Sent, but the visit was full",
  held: "Held, never confirmed",
  joined: "Taken for another dart (one each)",
  merged: "Taken for another dart (within 15 mm)",
};
type Cause = keyof typeof CAUSES;

function causeOf(
  i: number,
  darts: Thrown[],
  cameras: SimulatedCamera[],
  reports: Report[],
  merge: ReturnType<typeof play>["merge"],
): Cause {
  const seen = cameras.flatMap((c) => (c.readings[i] ? [{ id: c.id, ...c.readings[i] }] : []));
  if (seen.length === 0) return "unseen";
  /** Where the camera put this dart, give or take the jitter between frames. */
  const isThis = (s: Sighting, r: { dx: number; dy: number }) =>
    (gapMm(s, { x: darts[i]!.x + r.dx, y: darts[i]!.y + r.dy }) ?? Infinity) < 3;
  const sent = seen.filter((r) => reports.some((p) => p.camera === r.id && isThis(p.sighting, r)));
  if (sent.length === 0) return "notSent";
  const reasons = merge.heldDarts.filter((h) => sent.some((r) => isThis(h.dart, r))).map((h) => h.reason);
  if (reasons.includes("full")) return "full";
  if (reasons.includes("unconfirmed")) return "held";
  return reasons.includes("one-each") ? "joined" : "merged";
}

interface Row extends Record<Cause, number> {
  missed: number;
  extra: number;
  wrong: number;
  /** Visits with every dart counted once; and with each in the right segment too. */
  countRight: number;
  perfect: number;
  /** Of the held darts: not visible to the other camera, so it could never confirm them. */
  heldHidden: number;
}
const emptyRow = (): Row => ({
  missed: 0,
  extra: 0,
  wrong: 0,
  countRight: 0,
  perfect: 0,
  heldHidden: 0,
  unseen: 0,
  notSent: 0,
  full: 0,
  held: 0,
  joined: 0,
  merged: 0,
});

function compare(mix: Mix, visits: number, seed = 1) {
  const r = random(seed);
  const rows = new Map<string, Row>([["one camera", emptyRow()]]);
  for (const name of Object.keys(RULES)) rows.set(name, emptyRow());
  for (let v = 0; v < visits; v++) {
    const darts = throwVisit(r);
    const until = darts[2]!.at + 4000;
    const cameras = [watch(r, -1, darts, mix, until), watch(r, 1, darts, mix, until)];
    const reports = cameras.map((c) => reportsOf(c, darts, until, r.normal));
    const tally = (name: string, watching: SimulatedCamera[]) => {
      const sent = reports.slice(0, watching.length).flat();
      const { score, merge } = play(watching, sent, RULES[name] ?? RULES["count everything"]!);
      const row = rows.get(name)!;
      const e = errors(score, darts, 30);
      row.missed += e.missed;
      row.extra += e.extra;
      row.wrong += e.wrong;
      if (e.missed + e.extra === 0) row.countRight++;
      if (e.missed + e.extra + e.wrong === 0) row.perfect++;
      const found = pairUp(score, darts, 30);
      for (const i of darts.keys()) {
        if (found.has(i)) continue;
        const cause = causeOf(i, darts, watching, sent, merge);
        row[cause]++;
        if (cause === "held" && watching.some((c) => c.readings[i] === null)) row.heldHidden++;
      }
    };
    tally("one camera", cameras.slice(0, 1));
    for (const name of Object.keys(RULES)) tally(name, cameras);
  }
  for (const row of rows.values()) {
    for (const k of Object.keys(row) as (keyof Row)[])
      row[k] *= 100 / (k === "perfect" || k === "countRight" ? visits : visits * 3);
  }
  return rows;
}

const total = (r: Row) => r.missed + r.extra + r.wrong;

// Longer than the usual 30 seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

// Replaying the 989 real visits through TurnTracker gives 4.6 to 5.4 missed, 2.6 to 3.6 extra and 2.6 to 3.4 in
// the wrong segment per 100 darts, and the right count in 84 to 86% of the visits.
it("one simulated camera makes about as many errors as the real one", () => {
  const one = compare({ extras: "together", hidden: 0, wrongSpot: 0.02 }, 1500).get("one camera")!;
  expect(one.missed).toBeGreaterThan(3.8);
  expect(one.missed).toBeLessThan(6);
  expect(one.extra).toBeGreaterThan(2.2);
  expect(one.extra).toBeLessThan(4);
  expect(one.wrong).toBeGreaterThan(2.2);
  expect(one.wrong).toBeLessThan(5);
  expect(one.countRight).toBeGreaterThan(82);
  expect(one.countRight).toBeLessThan(89);
});

it("two cameras with the rules beat one camera, and beat counting everything", () => {
  const rows = compare({ extras: "together", hidden: 0.05, wrongSpot: 0.02 }, 400);
  const both = rows.get("1 second + one each")!;
  expect(both.perfect).toBeGreaterThan(rows.get("one camera")!.perfect);
  expect(total(both)).toBeLessThan(total(rows.get("count everything")!));
  const combined = rows.get("in use: 1 second + one each + combine")!;
  expect(combined.wrong).toBeLessThan(both.wrong);
  expect([combined.missed, combined.extra]).toEqual([both.missed, both.extra]);
});

it.runIf(process.env.VISITS)(
  "prints the full comparison",
  () => {
    const visits = Number(process.env.VISITS);
    const out: string[] = [];
    const averages = new Map<string, Map<string, Row[]>>();
    const n = (x: number) => x.toFixed(1);
    for (const extras of ["together", "alone", "often"] as const)
      for (const hidden of [0, 0.05, 0.15])
        for (const wrongSpot of [0.02, 0.06]) {
          out.push(`\n### Extras ${extras}, hidden ${hidden * 100}%, wrong spot ${wrongSpot * 100}%\n`);
          out.push("| | Missed | Extra | Wrong segment | Count right | Visits right | Held (hidden) | Joined |");
          out.push("|---|---|---|---|---|---|---|---|");
          for (const [name, r] of compare({ extras, hidden, wrongSpot }, visits)) {
            out.push(
              `| ${name} | ${n(r.missed)} | ${n(r.extra)} | ${n(r.wrong)} | ${n(r.countRight)}% | ${n(r.perfect)}% | ${n(r.held)} (${n(r.heldHidden)}) | ${r.joined.toFixed(2)} |`,
            );
            for (const group of [
              `extras ${extras}`,
              `hidden ${hidden * 100}%`,
              `wrong spot ${wrongSpot * 100}%`,
              "all",
            ]) {
              const rules = averages.get(group) ?? new Map<string, Row[]>();
              averages.set(group, rules.set(name, [...(rules.get(name) ?? []), r]));
            }
          }
        }
    const groups = ["all", ...[...averages.keys()].filter((g) => g !== "all").sort()];
    const table = (title: string, value: (r: Row) => number) => {
      out.push(`\n### ${title}\n`, `| | ${groups.join(" | ")} |`, `|---|${groups.map(() => "---|").join("")}`);
      for (const name of ["one camera", ...Object.keys(RULES)]) {
        const cells = groups.map((g) => {
          const rows = averages.get(g)!.get(name)!;
          return n(rows.reduce((sum, r) => sum + value(r), 0) / rows.length);
        });
        out.push(`| ${name} | ${cells.join(" | ")} |`);
      }
    };
    table("Visits right (%), average", (r) => r.perfect);
    table("Count right (%), average", (r) => r.countRight);
    table("Missed per 100 darts, average", (r) => r.missed);
    table("Extra per 100 darts, average", (r) => r.extra);
    table("Wrong segment per 100 darts, average", (r) => r.wrong);
    for (const [cause, title] of Object.entries(CAUSES))
      table(`Missed per 100 darts: ${title}`, (r) => r[cause as Cause]);
    table("Of the held darts: hidden from the other camera", (r) => r.heldHidden);
    table("Taken for another dart (one each), per 1,000 darts", (r) => r.joined * 10);
    console.log(out.join("\n"));
  },
  120_000,
);
