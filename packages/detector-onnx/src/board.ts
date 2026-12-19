/**
 * Dartboard geometry and scoring.
 *
 * Board coordinates are millimetres with the bull at the origin, x to the right and
 * y downwards (image orientation). The four calibration points sit on the outer edge
 * of the double ring at the wires between 5/20 (top), 17/3 (bottom), 8/11 (left) and
 * 13/6 (right), in that order.
 */
export interface Point {
  x: number;
  y: number;
}

export const R_DOUBLE = 170.0;
export const R_TREBLE = 107.4;
export const RING_WIDTH = 10.0;
export const R_OUTER_BULL = 15.9;
export const R_INNER_BULL = 6.35;

/** Clockwise from the top. */
export const NUMBERS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const CAL_ANGLES_DEG = [99, 279, 189, 9];

export const CALIBRATION_MM: Point[] = CAL_ANGLES_DEG.map((a) => ({
  x: R_DOUBLE * Math.cos((a * Math.PI) / 180),
  y: -R_DOUBLE * Math.sin((a * Math.PI) / 180),
}));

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

export interface Score {
  /** Segment in standard notation: "S20", "D16", "T19", "SB" (25), "DB" (bull, 50) or "MISS". */
  segment: string;
  score: number;
}

/** Score a dart at board position (x, y) in mm. */
export function scoreMm(x: number, y: number): Score {
  const r = Math.hypot(x, y);
  if (r <= R_INNER_BULL) return { segment: "DB", score: 50 };
  if (r <= R_OUTER_BULL) return { segment: "SB", score: 25 };
  if (r > R_DOUBLE) return { segment: "MISS", score: 0 };
  const angle = ((((Math.atan2(-y, x) * 180) / Math.PI) % 360) + 360) % 360;
  const n = NUMBERS[Math.floor(((((99 - angle) % 360) + 360) % 360) / 18)]!;
  if (r >= R_DOUBLE - RING_WIDTH) return { segment: `D${n}`, score: 2 * n };
  if (r >= R_TREBLE - RING_WIDTH && r <= R_TREBLE) return { segment: `T${n}`, score: 3 * n };
  return { segment: `S${n}`, score: n };
}

/** Points value of a segment string (inverse of scoreMm's labels). */
export function segmentScore(segment: string): number {
  if (segment === "DB") return 50;
  if (segment === "SB") return 25;
  if (segment === "MISS") return 0;
  const mult = ({ S: 1, D: 2, T: 3 } as Record<string, number>)[segment.charAt(0)];
  const n = Number(segment.slice(1));
  if (!mult || !Number.isInteger(n) || n < 1 || n > 20) throw new Error(`bad segment ${segment}`);
  return mult * n;
}
