import { BOARD, BOARD_NUMBERS, polar, segmentAt, segmentCenter, type Point, type Segment } from "@knurl/rules";

/**
 * The board is drawn with its rings widened so a thumb can hit them; a real treble ring is only 10 mm of a 170 mm
 * radius. Each real band (bull, single, treble, ...) maps linearly onto a wider display band, angles are unchanged,
 * and taps are mapped back to real board millimetres before `segmentAt()` is asked. Every `segmentCenter()` point lies
 * inside its own display band, so a test that clicks real segment centres on the drawn board still hits that segment.
 */
const REAL_RADII = [
  0,
  BOARD.innerBull,
  BOARD.outerBull,
  BOARD.trebleOuter - BOARD.ringWidth,
  BOARD.trebleOuter,
  BOARD.doubleOuter - BOARD.ringWidth,
  BOARD.doubleOuter,
] as const;

/** Display radii in the same units as the SVG viewBox (board millimetres). */
// The outer edge equals the real one, so the mapping outside the board is the identity and taps there stay "MISS".
export const DISPLAY_RADII = [0, 10, 26, 82, 106, 144, BOARD.doubleOuter] as const;

/** Radius the numbers are drawn at, outside the double ring. */
export const NUMBER_RADIUS = 186;

/** Half the side of the SVG viewBox: the board plus its number ring. */
export const VIEW_RADIUS = 200;

function warp(r: number, from: readonly number[], to: readonly number[]): number {
  for (let i = 1; i < from.length; i++) {
    const hi = from[i]!;
    if (r <= hi) {
      const lo = from[i - 1]!;
      return to[i - 1]! + ((r - lo) / (hi - lo)) * (to[i]! - to[i - 1]!);
    }
  }
  // Outside the board both scales agree, so a tap in the number ring stays a miss.
  return to[to.length - 1]! + (r - from[from.length - 1]!);
}

function scale(p: Point, from: readonly number[], to: readonly number[]): Point {
  const r = Math.hypot(p.x, p.y);
  if (r === 0) return { x: 0, y: 0 };
  const k = warp(r, from, to) / r;
  return { x: p.x * k, y: p.y * k };
}

/** Real board position (mm) to where it is drawn. */
export function toDisplay(p: Point): Point {
  return scale(p, REAL_RADII, DISPLAY_RADII);
}

/** A point on the drawn board to the real board position (mm) it stands for. */
export function fromDisplay(p: Point): Point {
  return scale(p, DISPLAY_RADII, REAL_RADII);
}

/** A tap on the board: the segment hit and the real board position in mm (bull at the origin, x right, y down). */
export interface BoardSelection {
  segment: Segment;
  x: number;
  y: number;
}

/** What a tap at a point on the drawn board (viewBox units) selects. */
export function selectionAt(display: Point): BoardSelection {
  const p = fromDisplay(display);
  return { segment: segmentAt(p.x, p.y), x: p.x, y: p.y };
}

/** Where a segment's marker is drawn. */
export function displayCenter(segment: Segment): Point {
  return toDisplay(segmentCenter(segment));
}

export type SegmentTone = "black" | "cream" | "red" | "green";

export interface SegmentShape {
  segment: Segment;
  tone: SegmentTone;
  /** SVG path data, or undefined for the bulls, which are circles of radius `r`. */
  d?: string;
  r?: number;
}

/** Rounds SVG coordinates to two decimals. */
export const round2 = (n: number) => Number(n.toFixed(2));
const f = round2;

function sector(r1: number, r2: number, from: number, to: number): string {
  const a = polar(from, r2);
  const b = polar(to, r2);
  const c = polar(to, r1);
  const d = polar(from, r1);
  return `M${f(a.x)} ${f(a.y)}A${r2} ${r2} 0 0 1 ${f(b.x)} ${f(b.y)}L${f(c.x)} ${f(c.y)}A${r1} ${r1} 0 0 0 ${f(d.x)} ${f(d.y)}Z`;
}

/** Every drawn area of the board, outer single and inner single separately, then the single and double bull. */
export function boardShapes(): SegmentShape[] {
  const [, inner, outer, trebleIn, trebleOut, doubleIn, doubleOut] = DISPLAY_RADII;
  const shapes: SegmentShape[] = [];
  BOARD_NUMBERS.forEach((n, i) => {
    const from = i * 18 - 9;
    const to = from + 18;
    const single: SegmentTone = i % 2 === 0 ? "black" : "cream";
    const ring: SegmentTone = i % 2 === 0 ? "red" : "green";
    shapes.push(
      { segment: `S${n}`, tone: single, d: sector(outer, trebleIn, from, to) },
      { segment: `T${n}`, tone: ring, d: sector(trebleIn, trebleOut, from, to) },
      { segment: `S${n}`, tone: single, d: sector(trebleOut, doubleIn, from, to) },
      { segment: `D${n}`, tone: ring, d: sector(doubleIn, doubleOut, from, to) },
    );
  });
  shapes.push({ segment: "SB", tone: "green", r: outer }, { segment: "DB", tone: "red", r: inner });
  return shapes;
}
