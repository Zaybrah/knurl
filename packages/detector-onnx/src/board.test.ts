import { describe, expect, it } from "vitest";
import { applyHomography, CALIBRATION_MM, homography, segmentAt } from "./board";
import { cropsClose, decodeOutputs, nextCrop } from "./detector";

/** Point at r mm, `deg` degrees counter-clockwise from the +x axis (maths angle). */
const polarCcw = (r: number, deg: number) => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: -r * Math.sin((deg * Math.PI) / 180),
});

describe("calibration points", () => {
  it("sit on the outer double wire between the expected numbers", () => {
    // just inside the double ring, a few degrees either side of each calibration point
    const inside = (p: { x: number; y: number }, turn: number) => {
      const a = Math.atan2(p.y, p.x) + (turn * Math.PI) / 180;
      return segmentAt(165 * Math.cos(a), 165 * Math.sin(a));
    };
    const [top, bottom, left, right] = CALIBRATION_MM as [
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
      { x: number; y: number },
    ];
    expect([inside(top, -3), inside(top, 3)].sort()).toEqual(["D20", "D5"]);
    expect([inside(bottom, -3), inside(bottom, 3)].sort()).toEqual(["D17", "D3"]);
    expect([inside(left, -3), inside(left, 3)].sort()).toEqual(["D11", "D8"]);
    expect([inside(right, -3), inside(right, 3)].sort()).toEqual(["D13", "D6"]);
    for (const p of CALIBRATION_MM) expect(Math.hypot(p.x, p.y)).toBeCloseTo(170, 6);
  });
});

describe("homography", () => {
  it("round-trips through a perspective view of the board", () => {
    const img = [
      { x: 400, y: 110 },
      { x: 430, y: 690 },
      { x: 120, y: 420 },
      { x: 700, y: 380 },
    ];
    const toImg = homography(CALIBRATION_MM, img)!;
    const toBoard = homography(img, CALIBRATION_MM)!;
    const back = applyHomography(toBoard, applyHomography(toImg, polarCcw(103, 90)));
    expect(segmentAt(back.x, back.y)).toBe("T20");
  });

  it("returns null for degenerate points", () => {
    const p = { x: 1, y: 1 };
    expect(homography([p, p, p, p], CALIBRATION_MM)).toBeNull();
  });
});

describe("decodeOutputs", () => {
  it("returns calibration points and scored darts in frame pixels", () => {
    const g = 8;
    const plane = g * g;
    const peaks = new Float32Array(5 * plane);
    const offsets = new Float32Array(2 * plane).fill(0.5);
    const cells = [
      [4, 1],
      [4, 7],
      [1, 4],
      [7, 4],
    ] as const;
    cells.forEach(([x, y], c) => (peaks[c * plane + y * g + x] = 0.9));
    peaks[4 * plane + 4 * g + 4] = 0.8;
    const r = decodeOutputs(peaks, offsets, g, 1, { x: 0, y: 0, size: 32 }, 0.3, 0.2, 3);
    expect(r.boardFound).toBe(true);
    expect(r.calibration[0]).toMatchObject({ x: 18, y: 6 });
    expect(r.darts.map((d) => [d.segment, d.score])).toEqual([["DB", 50]]);
  });

  it("reports no board and no darts when a calibration point is missing", () => {
    const g = 8;
    const peaks = new Float32Array(5 * g * g);
    peaks[4 * g * g + 10] = 0.9;
    const r = decodeOutputs(peaks, new Float32Array(2 * g * g), g, 1, { x: 0, y: 0, size: 32 }, 0.3, 0.2, 3);
    expect(r.boardFound).toBe(false);
    expect(r.darts).toEqual([]);
  });
});

describe("crops", () => {
  it("fits a crop around a board at the training scale", () => {
    const toImg = homography(CALIBRATION_MM, [
      { x: 469, y: 200 },
      { x: 531, y: 600 },
      { x: 300, y: 431 },
      { x: 700, y: 369 },
    ])!;
    const cal = CALIBRATION_MM.map((p) => applyHomography(toImg, p));
    const c = nextCrop(cal, 1280, 720);
    expect(c.x + c.size / 2).toBeCloseTo(500, 0);
    expect(c.y + c.size / 2).toBeCloseTo(400, 0);
    expect(cropsClose(c, c)).toBe(true);
    expect(cropsClose(c, { ...c, size: c.size * 1.3 })).toBe(false);
  });
});
