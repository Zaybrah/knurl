import type { Segment } from "@knurl/rules";

/** How a segment is read out by a screen reader: "treble 20", "double 16", "single bull", "bull", "miss". */
export function spokenSegment(segment: Segment): string {
  if (segment === "MISS") return "miss";
  if (segment === "SB") return "single bull";
  if (segment === "DB") return "bull";
  const kind = segment[0] === "T" ? "treble" : segment[0] === "D" ? "double" : "single";
  return `${kind} ${segment.slice(1)}`;
}
