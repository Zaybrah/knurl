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

/**
 * How far the 20 is from the top of the picture, in degrees clockwise around the bull, going by these four calibration
 * points. Null when they aren't a board.
 */
export function slantOf(calibration: Point[]): number | null {
  const h = homography(CALIBRATION_MM, calibration);
  if (!h) return null;
  const [bull, twenty] = [applyHomography(h, { x: 0, y: 0 }), applyHomography(h, { x: 0, y: -BOARD.trebleOuter })];
  return (Math.atan2(twenty.x - bull.x, bull.y - twenty.y) * 180) / Math.PI;
}

/** How the camera sees the board. */
export interface BoardView {
  /**
   * How flat the board's oval is: its short side divided by its long side, at the bull. 1 is straight in front;
   * the angle from there is acos(oval), so about 0.87 at 30, 0.71 at 45 and 0.5 at 60 degrees.
   */
  oval: number;
  /** The longest side of the double ring's outline, as part of the short side of the picture. */
  fill: number;
}

/** The view that goes with four calibration points, or null when no camera in front of a board can see them so. */
export function boardView(calibration: Point[], frameWidth: number, frameHeight: number): BoardView | null {
  const h = homography(CALIBRATION_MM, calibration);
  const oval = h && ovalOf(h);
  if (!h || !oval) return null;
  const ring = Array.from({ length: 36 }, (_, i) => applyHomography(h, polar(i * 10, BOARD.doubleOuter)));
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  const long = Math.max(span(ring.map((p) => p.x)), span(ring.map((p) => p.y)));
  return { oval, fill: long / Math.min(frameWidth, frameHeight) };
}

/** Beyond this angle from straight in front (degrees) the points are a mistake, not a board. */
const MAX_ANGLE_DEG = 70;

/** Whether the four points can be a board: not mirrored or crossed, and not seen from too far to the side. */
export function isBoard(calibration: Point[]): boolean {
  const h = homography(CALIBRATION_MM, calibration);
  const oval = h && ovalOf(h);
  return oval !== null && oval >= Math.cos((MAX_ANGLE_DEG * Math.PI) / 180);
}

/** Short side over long side of a small circle around the bull, or null when `h` mirrors or folds the board. */
function ovalOf(h: Homography): number | null {
  const [a, b, x, c, d, y, p, q] = h as [number, number, number, number, number, number, number, number, number];
  if (CALIBRATION_MM.some((m) => p * m.x + q * m.y + 1 <= 0)) return null;
  // How the picture stretches around the bull; the ratio of its singular values is the shape of the oval.
  const [xx, xy, yx, yy] = [a - x * p, b - x * q, c - y * p, d - y * q];
  const area = xx * yy - xy * yx;
  if (!(area > 0)) return null;
  const sum = xx * xx + xy * xy + yx * yx + yy * yy;
  return (sum - Math.sqrt(Math.max(0, sum * sum - 4 * area * area))) / (2 * area);
}
