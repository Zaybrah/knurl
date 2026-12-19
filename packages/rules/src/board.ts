import type { BoardNumber, Segment } from "./segment";

/**
 * Board geometry in millimetres: bull at the origin, x to the right, y downwards (image orientation).
 * The same convention and radii are used by the detection model.
 */
export const BOARD = {
  doubleOuter: 170.0,
  trebleOuter: 107.4,
  ringWidth: 10.0,
  outerBull: 15.9,
  innerBull: 6.35,
} as const;

/** Clockwise from the top. */
export const BOARD_NUMBERS: readonly BoardNumber[] = [
  20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5,
];

const SECTOR = 18;

export interface Point {
  x: number;
  y: number;
}

/** The segment at a board position in mm. */
export function segmentAt(x: number, y: number): Segment {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return "MISS";
  const r = Math.hypot(x, y);
  if (r <= BOARD.innerBull) return "DB";
  if (r <= BOARD.outerBull) return "SB";
  if (r > BOARD.doubleOuter) return "MISS";
  // Angle clockwise from straight up, in degrees, with the 20 sector centred on 0.
  const clockwise = ((Math.atan2(x, -y) * 180) / Math.PI + 360 + SECTOR / 2) % 360;
  const n = BOARD_NUMBERS[Math.floor(clockwise / SECTOR) % 20]!;
  if (r >= BOARD.doubleOuter - BOARD.ringWidth) return `D${n}`;
  if (r >= BOARD.trebleOuter - BOARD.ringWidth && r <= BOARD.trebleOuter) return `T${n}`;
  return `S${n}`;
}

/** Angle of a number's sector centre, clockwise from straight up, in degrees. */
export function sectorAngle(n: BoardNumber): number {
  return BOARD_NUMBERS.indexOf(n) * SECTOR;
}

/** A point in the middle of a segment's area (for singles: the larger, outer single). */
export function segmentCenter(s: Segment): Point {
  if (s === "DB") return { x: 0, y: 0 };
  if (s === "SB") return polar(0, (BOARD.innerBull + BOARD.outerBull) / 2);
  if (s === "MISS") return polar(0, BOARD.doubleOuter + 15);
  const n = Number(s.slice(1)) as BoardNumber;
  const { doubleOuter, trebleOuter, ringWidth } = BOARD;
  const r =
    s[0] === "D"
      ? doubleOuter - ringWidth / 2
      : s[0] === "T"
        ? trebleOuter - ringWidth / 2
        : (trebleOuter + doubleOuter - ringWidth) / 2;
  return polar(sectorAngle(n), r);
}

/** Point at `r` mm from the bull, `deg` degrees clockwise from straight up. */
export function polar(deg: number, r: number): Point {
  const a = (deg * Math.PI) / 180;
  return { x: r * Math.sin(a), y: -r * Math.cos(a) };
}
