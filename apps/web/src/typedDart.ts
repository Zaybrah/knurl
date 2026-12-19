import { isSegment, type Segment } from "@knurl/rules";

/**
 * Reads a typed dart: "T20", "D16", "S5" or just "5", "25" or "SB" (single bull), "50", "DB" or
 * "bull", and "M", "miss" or "0". Returns null for anything else.
 */
export function parseTypedDart(input: string): Segment | null {
  const v = input.trim().toUpperCase().replace(/\s+/g, "");
  if (!v) return null;
  if (v === "M" || v === "MISS" || v === "0") return "MISS";
  if (v === "25" || v === "SB" || v === "OB") return "SB";
  if (v === "50" || v === "DB" || v === "BULL") return "DB";
  if (/^\d{1,2}$/.test(v)) {
    const n = Number(v);
    return n >= 1 && n <= 20 ? (`S${n}` as Segment) : null;
  }
  return isSegment(v) ? v : null;
}
