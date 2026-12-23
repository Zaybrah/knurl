import type { Segment } from "@knurl/rules";

/** One dart as one camera reported it. */
export interface Sighting {
  segment: Segment;
  /** Board position in mm. */
  x: number;
  y: number;
  confidence?: number;
  /** When the server received it, in ms. */
  at: number;
}

export const gapMm = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
