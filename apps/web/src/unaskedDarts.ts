import type { DetectorEvent } from "@knurl/protocol/detector";

/** How many darts are in the board that the camera counted for itself while there was no game to count them in. */
export function unaskedDarts(before: number, e: DetectorEvent, playing: boolean): number {
  if (e.type === "takeout" || (e.type === "status" && e.status === "starting")) return 0;
  return e.type === "dart" && !playing ? before + 1 : before;
}
