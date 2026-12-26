import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { describe, expect, it } from "vitest";
import { PART_MM, twentyPart, wholeWidth, type Matrix } from "./twentyPicture";

const FRAME = { width: 1920, height: 1080 };
const WIDTH = 576;
const HEIGHT = WIDTH * (5 / 12);

/** The board from the side, turned in the picture, and where each point of it is. */
function seen(slant: number, { side = 0, size = 2, y = 540 } = {}) {
  const [a, s] = [(slant * Math.PI) / 180, (side * Math.PI) / 180];
  const at = (p: Point): Point => {
    const depth = 1 - (p.x * Math.sin(s)) / 1500;
    const [u, v] = [(size * p.x * Math.cos(s)) / depth, (size * p.y) / depth];
    return { x: 960 + u * Math.cos(a) - v * Math.sin(a), y: y + u * Math.sin(a) + v * Math.cos(a) };
  };
  return { points: CALIBRATION_MM.map(at), at };
}
const draw = ([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point => ({ x: a * x + c * y + e, y: b * x + d * y + f });

it.each([
  ["straight", 0, {}],
  ["on its side", 90, { size: 1.5 }],
  ["upside down", 180, {}],
  ["from the side", -20, { side: 45 }],
])("puts the number upright in the middle, however the board hangs: %s", (_, slant, view) => {
  const { points, at } = seen(slant, view);
  const matrix = twentyPart(points, FRAME, WIDTH)!;
  const place = (x: number, y: number) => draw(matrix, at({ x, y: y - PART_MM.middle }));
  const scale = WIDTH / PART_MM.width;
  for (const [x, y] of [
    [0, 0],
    [-25, 0],
    [25, 0],
    [0, -20],
    [0, 20],
  ] as const) {
    const p = place(x, y);
    // Close enough to read it, also when the board is seen from the side.
    expect(Math.hypot(p.x - (WIDTH / 2 + x * scale), p.y - (HEIGHT / 2 + y * scale))).toBeLessThan(6);
  }
});

it("has nothing to show when the number isn't in the picture, or without a board", () => {
  expect(twentyPart(seen(0, { y: 380 }).points, FRAME, WIDTH)).toBeNull();
  expect(twentyPart(seen(0, { y: 450 }).points, FRAME, WIDTH)).not.toBeNull();
  expect(
    twentyPart(
      [0, 1, 2, 3].map(() => ({ x: 5, y: 5 })),
      FRAME,
      WIDTH,
    ),
  ).toBeNull();
  // The same homography as the lines over the picture.
  expect(homography(CALIBRATION_MM, seen(10).points)).not.toBeNull();
  expect(applyHomography(homography(CALIBRATION_MM, seen(0).points)!, { x: 0, y: 0 }).x).toBeCloseTo(960);
});

describe("the picture for whose board it is", () => {
  it("shows the whole width as it is, with the middle of the board halfway down", () => {
    for (const [slant, y] of [
      [0, 300],
      [25, 700],
    ] as const) {
      const { points, at } = seen(slant, { y, size: 1 });
      const { matrix } = wholeWidth(points, FRAME, WIDTH)!;
      expect(draw(matrix, at({ x: 0, y: 0 })).y).toBeCloseTo(HEIGHT / 2);
      // Upright, also when the board isn't, and from edge to edge.
      expect(draw(matrix, { x: 0, y }).x).toBeCloseTo(0);
      expect(draw(matrix, { x: FRAME.width, y }).x).toBeCloseTo(WIDTH);
      expect(draw(matrix, { x: FRAME.width, y }).y).toBeCloseTo(HEIGHT / 2);
    }
  });

  it("has the two long lines where the model takes them, from the bull on", () => {
    const { points, at } = seen(25, { y: 700, size: 1 });
    const { view, lines } = wholeWidth(points, FRAME, WIDTH)!;
    expect(view).toBe("0 300.0 1920 800.0");
    const ends = [...lines.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    const wire = (deg: number, r: number) =>
      at({ x: r * Math.sin((deg * Math.PI) / 180), y: -r * Math.cos((deg * Math.PI) / 180) });
    [wire(-9, 15.9), wire(-9, 225), wire(9, 15.9), wire(9, 225)].forEach((p, i) => {
      expect(Math.hypot(ends[i]!.x - p.x, ends[i]!.y - p.y)).toBeLessThan(1);
    });
  });

  it("has nothing to show without a board", () => {
    expect(
      wholeWidth(
        [0, 1, 2, 3].map(() => ({ x: 5, y: 5 })),
        FRAME,
        WIDTH,
      ),
    ).toBeNull();
  });
});
