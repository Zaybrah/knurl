import { expect, it } from "vitest";
import { dartAt } from "./computer";
import { cricketTarget } from "./computer-cricket";
import { cricketScorer } from "./cricket";
import { cricketSpread, PEOPLE_IN_CRICKET } from "./cricket-level";
import { computerDart, computerSpread, generatorFor, segmentValue } from "./index";

const LEGS = 2500;

/** What it scores with three darts until 80% of 501 is gone. */
function averageIn01(level: number): number {
  let [points, darts] = [0, 0];
  for (let leg = 0; leg < LEGS; leg++) {
    let remaining = 501;
    for (let i = 0; remaining > 100; i++) {
      const at = { remaining, opened: true, dartsLeft: 3 - (i % 3), outMode: "double" } as const;
      const { segment } = computerDart(at, computerSpread(level), generatorFor(`01 ${leg} ${i}`));
      remaining -= segmentValue(segment);
      points += segmentValue(segment);
      darts++;
    }
  }
  return (3 * points) / darts;
}

/** Its marks per round until it has closed six numbers. */
function marksInCricket(spreadMm: number): number {
  let [hits, darts] = [0, 0];
  for (let leg = 0; leg < LEGS; leg++) {
    const { scorer, marks, points } = cricketScorer({
      kind: "cricket",
      players: ["Computer", "Ann"],
      mode: "standard",
    });
    scorer.startTurn(0);
    while (marks[0]!.filter((m) => m >= 3).length < 6) {
      const target = cricketTarget({ marks, points }, 0, "standard");
      hits += scorer.dart(0, dartAt(target, spreadMm, generatorFor(`cricket ${leg} ${darts}`))).marks;
      darts++;
    }
  }
  return (3 * hits) / darts;
}

/** What people hit with this average, on the line between two ratings. */
function peopleWith(average: number): number {
  const above = PEOPLE_IN_CRICKET.findIndex(([a]) => a >= average);
  const [[a, m], [b, n]] = [PEOPLE_IN_CRICKET[above - 1]!, PEOPLE_IN_CRICKET[above]!];
  return m + ((average - a) / (b - a)) * (n - m);
}

it.each([30, 40, 50, 60, 70, 80, 90, 100])(
  "hits as many marks at level %d as people with that average",
  { timeout: 20_000 },
  (level) => {
    const people = peopleWith(averageIn01(level));
    expect(Math.abs(marksInCricket(cricketSpread(level)) - people)).toBeLessThan(0.05);
    // With the hand of X01 it would be too strong for them.
    expect(marksInCricket(computerSpread(level))).toBeGreaterThan(1.2 * people);
  },
);

it("is never weaker than level 20 in X01, and better with each level", () => {
  for (let level = 20; level <= 100; level++) expect(cricketSpread(level)).toBeLessThanOrEqual(computerSpread(20));
  expect(cricketSpread(20)).toBe(computerSpread(20));
  for (let level = 25; level < 100; level++) expect(cricketSpread(level + 1)).toBeLessThan(cricketSpread(level));
});
