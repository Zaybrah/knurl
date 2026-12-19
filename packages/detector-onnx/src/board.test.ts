import { describe, expect, it } from "vitest";
import { applyHomography, CALIBRATION_MM, homography, scoreMm, segmentScore } from "./board";
import { cropsClose, decodeOutputs, nextCrop } from "./detector";

const polar = (r: number, deg: number) => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: -r * Math.sin((deg * Math.PI) / 180),
});
const seg = (r: number, deg: number) => {
  const p = polar(r, deg);
  return scoreMm(p.x, p.y).segment;
};

describe("scoreMm", () => {
  it("scores bulls, rings and misses", () => {
    expect(scoreMm(0, 0)).toEqual({ segment: "DB", score: 50 });
    expect(scoreMm(10, 0)).toEqual({ segment: "SB", score: 25 });
    expect(seg(103, 90)).toBe("T20");
    expect(seg(165, 90)).toBe("D20");
    expect(seg(130, 90)).toBe("S20");
    expect(seg(50, 0)).toBe("S6");
    expect(seg(103, 180)).toBe("T11");
    expect(seg(165, 270)).toBe("D3");
    expect(seg(175, 10)).toBe("MISS");
  });

  it("splits sectors on the wires", () => {
    expect(seg(103, 81.5)).toBe("T20");
    expect(seg(103, 80.5)).toBe("T1");
    expect(seg(103, 99.5)).toBe("T5");
  });

  it("maps segments to points", () => {
    expect(segmentScore("T20")).toBe(60);
    expect(segmentScore("SB")).toBe(25);
    expect(segmentScore("MISS")).toBe(0);
    expect(() => segmentScore("T21")).toThrow();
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
    const back = applyHomography(toBoard, applyHomography(toImg, polar(103, 90)));
    expect(scoreMm(back.x, back.y).segment).toBe("T20");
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
    expect(r.darts.map((d) => d.segment)).toEqual(["DB"]);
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
    const toImg = homography(
      CALIBRATION_MM,
      [
        { x: 500, y: 200 },
        { x: 500, y: 600 },
        { x: 300, y: 400 },
        { x: 700, y: 400 },
      ].map((p, i) => ({ x: p.x + [-31, 31, 0, 0][i]!, y: p.y + [0, 0, 31, -31][i]! })),
    )!;
    const cal = CALIBRATION_MM.map((p) => applyHomography(toImg, p));
    const c = nextCrop(cal, 1280, 720);
    expect(c.x + c.size / 2).toBeCloseTo(500, 0);
    expect(c.y + c.size / 2).toBeCloseTo(400, 0);
    expect(cropsClose(c, c)).toBe(true);
    expect(cropsClose(c, { ...c, size: c.size * 1.3 })).toBe(false);
  });
});
