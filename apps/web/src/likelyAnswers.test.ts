import { ALL_SEGMENTS, polar, segmentAt, segmentCenter, type Dart, type Segment } from "@knurl/rules";
import { expect, it } from "vitest";
import { likelyAnswers } from "./likelyAnswers";

/** A dart at that place on the board: degrees clockwise from the 20, and mm from the bull. */
const dartAt = (deg: number, r: number): Dart => {
  const { x, y } = polar(deg, r);
  return { segment: segmentAt(x, y), x, y };
};

it("gives the segments beside it, the nearest wire first", () => {
  // Counted as S20, 2 mm from the wire of 5, and further from the treble and from 1.
  const near5 = dartAt(-9 + (2 / 115) * (180 / Math.PI), 115);
  expect(near5.segment).toBe("S20");
  expect(likelyAnswers(near5)).toEqual(["S5", "T20", "S1"]);
  expect(likelyAnswers(dartAt(8, 111))).toEqual(["S1", "T20", "S5"]);
  // Just under the treble, and just above the bull.
  expect(likelyAnswers(dartAt(0, 96))[0]).toBe("T20");
  expect(likelyAnswers(dartAt(0, 17))[0]).toBe("SB");
  expect(likelyAnswers(dartAt(0, 158))[0]).toBe("D20");
});

it("doesn't offer the same twice, a miss, or what is in the score now", () => {
  // The single is on both sides of the treble.
  expect(likelyAnswers(dartAt(1, 105))).toEqual(["S20", "T1", "T5"]);
  // Outside the double is a miss, which has a button of its own.
  expect(likelyAnswers(dartAt(-1, 169))).toEqual(["S20", "D5", "D1"]);
  for (const segment of ALL_SEGMENTS) {
    const answers = likelyAnswers({ segment });
    expect(new Set(answers).size).toBe(answers.length);
    expect(answers).not.toContain(segment);
    expect(answers).not.toContain("MISS");
    expect(answers.length).toBeLessThanOrEqual(3);
  }
});

it("has fewer for the bulls and outside the board", () => {
  expect(likelyAnswers(dartAt(90, 14))).toEqual(["S6", "DB"]);
  expect(likelyAnswers(dartAt(90, 8))).toEqual(["DB", "S6"]);
  expect(likelyAnswers(dartAt(90, 3))).toEqual(["SB"]);
  expect(likelyAnswers({ segment: "DB", x: 0, y: 0 })).toEqual(["SB"]);
  expect(likelyAnswers(dartAt(180, 172))).toEqual(["D3"]);
});

it("takes the middle of the segment when nobody knows where it was, or when that place is of another segment", () => {
  // The large part of the single: nearest to the treble and the double.
  expect(likelyAnswers({ segment: "S20" })).toHaveLength(3);
  expect(likelyAnswers({ segment: "S20" })).toEqual(likelyAnswers({ segment: "S20", ...segmentCenter("S20") }));
  expect(likelyAnswers({ segment: "S20", ...segmentCenter("S3") })).toEqual(likelyAnswers({ segment: "S20" }));
  expect(likelyAnswers({ segment: "T7" })).toEqual(["S7", "T19", "T16"]);
  // The middle of these says nothing about a side.
  expect([
    likelyAnswers({ segment: "SB" }),
    likelyAnswers({ segment: "DB" }),
    likelyAnswers({ segment: "MISS" }),
  ]).toEqual([["DB"], ["SB"], []]);
});

// Longer than the usual 5 seconds on a busy computer.
it("is right about which wire is nearest, all around the board", { timeout: 20_000 }, () => {
  const board: { x: number; y: number; segment: Segment }[] = [];
  for (let x = -190; x <= 190; x++) for (let y = -190; y <= 190; y++) board.push({ x, y, segment: segmentAt(x, y) });
  // Not in the middle of a segment: there two wires are equally near.
  for (let deg = 0.6; deg < 360; deg += 11.7)
    for (const r of [4, 11, 30, 70, 95, 102, 115, 135, 158, 165]) {
      const dart = dartAt(deg, r);
      const answers = likelyAnswers(dart);
      const found = new Map<Segment, number>();
      for (const { x, y, segment } of board) {
        const mm = Math.hypot(x - dart.x!, y - dart.y!);
        if (segment !== dart.segment && segment !== "MISS" && mm < (found.get(segment) ?? Infinity))
          found.set(segment, mm);
      }
      // The places that were looked at are up to 0.7 mm beside the nearest one.
      const about = `${deg.toFixed(1)} ${r}: ${answers.join(" ")}`;
      expect(found.get(answers[0]!)!, about).toBeLessThan(Math.min(...found.values()) + 1);
      const order = answers.map((s) => found.get(s)!);
      order.slice(1).forEach((mm, i) => expect(mm, about).toBeGreaterThan(order[i]! - 1));
    }
});
