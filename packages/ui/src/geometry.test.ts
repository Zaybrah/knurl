import { ALL_SEGMENTS, segmentCenter } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { selectionAt } from "./Board";
import { boardShapes, fromDisplay, toDisplay } from "./geometry";

const scoring = ALL_SEGMENTS.filter((s) => s !== "MISS");

describe("board geometry", () => {
  it("maps real positions to the drawn board and back", () => {
    for (const r of [0, 3, 6.35, 10, 15.9, 50, 97.4, 102, 107.4, 130, 160, 165, 170, 185]) {
      const a = (37 * Math.PI) / 180;
      const p = { x: r * Math.sin(a), y: -r * Math.cos(a) };
      const back = fromDisplay(toDisplay(p));
      expect(back.x).toBeCloseTo(p.x, 9);
      expect(back.y).toBeCloseTo(p.y, 9);
    }
  });

  it("selects the segment drawn under a segment's marker", () => {
    for (const s of scoring) expect(selectionAt(toDisplay(segmentCenter(s))).segment).toBe(s);
  });

  it("selects the right segment when real segment centres are clicked on the drawn board", () => {
    // End-to-end tests click segmentCenter() positions without knowing the rings are widened.
    for (const s of scoring) expect(selectionAt(segmentCenter(s)).segment).toBe(s);
  });

  it("selects MISS outside the double ring, including the number ring", () => {
    expect(selectionAt({ x: 0, y: -175 }).segment).toBe("MISS");
    expect(selectionAt({ x: 190, y: 0 }).segment).toBe("MISS");
  });

  it("reports taps in real board millimetres", () => {
    const sel = selectionAt(toDisplay({ x: 12, y: -140 }));
    expect(sel.segment).toBe("S20");
    expect(sel.x).toBeCloseTo(12, 9);
    expect(sel.y).toBeCloseTo(-140, 9);
  });

  it("draws every scoring segment", () => {
    const shapes = boardShapes();
    expect(shapes).toHaveLength(82);
    expect(new Set(shapes.map((s) => s.segment))).toEqual(new Set(scoring));
  });
});
