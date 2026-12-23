import { BOARD_NUMBERS, type BoardNumber, type Segment } from "@knurl/rules";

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
