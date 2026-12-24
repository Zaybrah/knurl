import { segmentAt, type Segment } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { combined, type Sighting } from "./sighting";

/** By its distance along the treble ring from the wire between 20 and 1: below zero is still the 20. */
const near = (mm: number, confidence?: number): Sighting => {
  const wire = Math.PI / 20;
  const [x, y] = [102 * Math.sin(wire) + mm * Math.cos(wire), -102 * Math.cos(wire) + mm * Math.sin(wire)];
  return { segment: segmentAt(x, y), x, y, at: 0, ...(confidence !== undefined && { confidence }) };
};
const plain = (segment: Segment, confidence?: number): Sighting => ({
  segment,
  at: 0,
  ...(confidence !== undefined && { confidence }),
});

describe("what several cameras make of one dart", () => {
  it("is their average, so the one that is further from the wire decides", () => {
    expect([near(-1).segment, near(3).segment]).toEqual(["T20", "T1"]);
    expect(combined([near(-1), near(3)]).segment).toBe("T1");
    expect(combined([near(-3), near(1)]).segment).toBe("T20");
    // Also a third one, and not the most confident one by itself.
    expect(combined([near(-1), near(3), near(-4)]).segment).toBe("T20");
    expect(combined([near(-1, 0.95), near(3, 0.7)]).segment).toBe("T1");
    const { x, y } = combined([near(-1), near(3)]);
    expect(x).toBeCloseTo(near(1).x!);
    expect(y).toBeCloseTo(near(1).y!);
  });

  it("is the most confident one when they are more than 10 mm apart: then one has the wrong spot", () => {
    expect(combined([near(-2, 0.6), near(8.1, 0.9)]).segment).toBe("T1");
    expect(combined([near(-2, 0.9), near(8.1, 0.6)])).toMatchObject({ segment: "T20", x: near(-2).x });
    // Two of three together leave out the one that is far away, when one of them is the most confident.
    expect(combined([near(-1, 0.9), near(3, 0.8), near(-12, 0.7)]).segment).toBe("T1");
    // Without a confidence a detector is trusted, and in a tie the first one stays.
    expect(combined([near(-2), near(8.1, 0.9)]).segment).toBe("T20");
    expect(combined([near(-2, 0.8), near(8.1, 0.8)]).segment).toBe("T20");
  });

  it("is what most of them say when one gives no position, and else the first", () => {
    expect(combined([plain("S20"), plain("S1"), near(3)]).segment).toBe("S20");
    expect(combined([plain("T20"), near(3), near(4)]).segment).toBe("T1");
    expect(combined([plain("S20", 0.5), plain("S1", 0.9)]).segment).toBe("S20");
  });
});
