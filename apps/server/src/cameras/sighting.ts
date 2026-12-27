import { BOARD, BOARD_NUMBERS, sectorAngle, segmentAt, type BoardNumber, type Segment } from "@knurl/rules";
import { AVERAGE_MM } from "./rules";

/** One dart as one camera reported it. */
export interface Sighting {
  segment: Segment;
  /** Board position in mm. Some detectors only send the segment. */
  x?: number;
  y?: number;
  confidence?: number;
  /** When the server received it, in ms. */
  at: number;
  /** Made while the camera was offline: `at` is when it arrived, which says nothing about when it was seen. */
  queued?: boolean;
}

type Place = Pick<Sighting, "x" | "y">;

/** The distance in mm, or null when one of the two has no position. */
export function gapMm(a: Place, b: Place): number | null {
  if (a.x === undefined || a.y === undefined || b.x === undefined || b.y === undefined) return null;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Without a confidence a detector is trusted. */
export const stronger = (a: Sighting, b: Sighting) => (a.confidence ?? 1) > (b.confidence ?? 1);

/**
 * What several cameras make of one dart, from the first report to the last: the average of those close to the most
 * confident one. When one has no position, the segment that most of them read. In a tie the first one stays.
 */
export function combined(readings: readonly [Sighting, ...Sighting[]]): Sighting {
  const best = readings.reduce((a, b) => (stronger(b, a) ? b : a));
  const near = readings.filter((r) => (gapMm(r, best) ?? Infinity) <= AVERAGE_MM);
  if (readings.some((r) => gapMm(r, r) === null)) {
    const votes = (r: Sighting) => readings.filter((o) => o.segment === r.segment).length;
    return readings.reduce((a, b) => (votes(b) > votes(a) ? b : a));
  }
  if (near.length < 2) return best;
  const mean = (of: (r: Sighting) => number) => near.reduce((sum, r) => sum + of(r), 0) / near.length;
  const [x, y] = [mean((r) => r.x!), mean((r) => r.y!)];
  return { ...best, x, y, segment: segmentAt(x, y) };
}

/** How far a place lies outside a segment, in mm: 0 in it. */
export function outsideMm(x: number, y: number, segment: Segment): number {
  const r = Math.hypot(x, y);
  const { innerBull, outerBull, trebleOuter, doubleOuter, ringWidth } = BOARD;
  const ring = (inner: number, outer: number) => Math.max(inner - r, r - outer, 0);
  if (segment === "DB") return ring(0, innerBull);
  if (segment === "SB") return ring(innerBull, outerBull);
  if (segment === "MISS") return ring(doubleOuter, Infinity);
  const from = sectorAngle(Number(segment.slice(1)) as BoardNumber);
  // From the middle of the sector, on either side.
  const angle = Math.abs((((Math.atan2(x, -y) * 180) / Math.PI - from + 540) % 360) - 180);
  const beside = Math.max(0, angle - 9) * (Math.PI / 180);
  const [treble, double] = [trebleOuter - ringWidth, doubleOuter - ringWidth];
  const areas: Record<string, [number, number][]> = {
    S: [
      [outerBull, treble],
      [trebleOuter, double],
    ],
    T: [[treble, trebleOuter]],
    D: [[double, doubleOuter]],
  };
  return Math.min(
    ...areas[segment[0]!]!.map(([inner, outer]) => {
      if (beside === 0) return ring(inner, outer);
      // The nearest point is on the wire beside it.
      const along = Math.min(outer, Math.max(inner, r * Math.cos(Math.min(beside, Math.PI / 2))));
      return Math.hypot(r * Math.cos(beside) - along, r * Math.sin(beside));
    }),
  );
}

/** Whether two segments share a wire, so that a dart next to it can be read as either. */
export function areNeighbours(a: Segment, b: Segment): boolean {
  const ringOf = (s: Segment) => (s.length > 1 && s !== "MISS" && !s.endsWith("B") ? s[0]! : s);
  const rings = [ringOf(a), ringOf(b)].sort().join(" ");
  if (rings === "DB SB" || rings === "S SB" || rings === "D MISS") return true;
  const [n, m] = [a, b].map((s) => BOARD_NUMBERS.indexOf(Number(s.slice(1)) as BoardNumber)) as [number, number];
  if (n < 0 || m < 0) return false;
  if (n === m) return rings === "S T" || rings === "D S";
  return ringOf(a) === ringOf(b) && [1, BOARD_NUMBERS.length - 1].includes(Math.abs(n - m));
}
