/**
 * Detector-side geometry on top of @knurl/rules: where the calibration points sit on the
 * board and the homography between image and board.
 *
 * Board coordinates follow @knurl/rules: millimetres, bull at the origin, x right, y down.
 * The four calibration points sit on the outer edge of the double ring at the wires between
 * 5/20 (top), 17/3 (bottom), 8/11 (left) and 13/6 (right), in that order.
 */
import { BOARD, polar, type Point } from "@knurl/rules";

export { BOARD, parseSegment, segmentAt, segmentValue, type Point, type Segment } from "@knurl/rules";

/** Calibration point angles, degrees clockwise from straight up. */
const CAL_ANGLES_DEG = [-9, 171, 261, 81];

export const CALIBRATION_MM: Point[] = CAL_ANGLES_DEG.map((deg) => polar(deg, BOARD.doubleOuter));

export type Homography = number[]; // row-major 3x3

/** Exact homography from 4 point pairs (h33 = 1), by Gaussian elimination. */
export function homography(src: Point[], dst: Point[]): Homography | null {
  if (src.length !== 4 || dst.length !== 4) throw new Error("homography needs 4 point pairs");
  // 8x9 augmented matrix, row-major
  const a = new Float64Array(72);
  const at = (r: number, c: number) => a[r * 9 + c]!;
  src.forEach(({ x, y }, i) => {
    const { x: u, y: v } = dst[i]!;
    a.set([x, y, 1, 0, 0, 0, -u * x, -u * y, u], 18 * i);
    a.set([0, 0, 0, x, y, 1, -v * x, -v * y, v], 18 * i + 9);
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(at(r, col)) > Math.abs(at(pivot, col))) pivot = r;
    if (Math.abs(at(pivot, col)) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = a.slice(pivot * 9, pivot * 9 + 9);
      a.copyWithin(pivot * 9, col * 9, col * 9 + 9);
      a.set(tmp, col * 9);
    }
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = at(r, col) / at(col, col);
      for (let c = col; c < 9; c++) a[r * 9 + c] = at(r, c) - f * at(col, c);
    }
  }
  const h: number[] = [];
  for (let i = 0; i < 8; i++) h.push(at(i, 8) / at(i, i));
  return [...h, 1];
}

export function applyHomography(h: Homography, p: Point): Point {
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const w = h6 * p.x + h7 * p.y + h8;
  return { x: (h0 * p.x + h1 * p.y + h2) / w, y: (h3 * p.x + h4 * p.y + h5) / w };
}
