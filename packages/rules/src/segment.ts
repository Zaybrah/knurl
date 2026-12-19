/**
 * Segment notation shared by the rules engine and the protocol:
 * "S1".."S20", "D1".."D20", "T1".."T20", "SB" (single bull, 25), "DB" (double bull, 50) and "MISS".
 */
export type BoardNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20;
export type Segment = `S${BoardNumber}` | `D${BoardNumber}` | `T${BoardNumber}` | "SB" | "DB" | "MISS";

export const SEGMENT_PATTERN = /^(?:[SDT](?:[1-9]|1[0-9]|20)|SB|DB|MISS)$/;

const NUMS = Array.from({ length: 20 }, (_, i) => (i + 1) as BoardNumber);

/** Every segment, in a stable order: singles, doubles, trebles, bulls, miss. */
export const ALL_SEGMENTS: readonly Segment[] = [
  ...NUMS.map((n) => `S${n}` as const),
  ...NUMS.map((n) => `D${n}` as const),
  ...NUMS.map((n) => `T${n}` as const),
  "SB",
  "DB",
  "MISS",
];

export function isSegment(value: unknown): value is Segment {
  return typeof value === "string" && SEGMENT_PATTERN.test(value);
}

export function parseSegment(value: string): Segment {
  const v = value.trim().toUpperCase();
  if (!isSegment(v)) throw new Error(`Not a segment: ${value}`);
  return v;
}

/** 1 for singles and the single bull, 2 for doubles and the double bull, 3 for trebles, 0 for a miss. */
export function multiplier(s: Segment): 0 | 1 | 2 | 3 {
  if (s === "MISS") return 0;
  if (s === "SB") return 1;
  if (s === "DB") return 2;
  return s[0] === "S" ? 1 : s[0] === "D" ? 2 : 3;
}

/** The number hit: 1..20, 25 for either bull, 0 for a miss. */
export function baseNumber(s: Segment): number {
  if (s === "MISS") return 0;
  if (s === "SB" || s === "DB") return 25;
  return Number(s.slice(1));
}

export function segmentValue(s: Segment): number {
  return multiplier(s) * baseNumber(s);
}

export function isDouble(s: Segment): boolean {
  return multiplier(s) === 2;
}

export function isTreble(s: Segment): boolean {
  return multiplier(s) === 3;
}
