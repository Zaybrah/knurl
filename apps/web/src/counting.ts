import { useEffect, useRef, useState } from "react";
import type { ShownStatus } from "./shownStatus";

/** After the camera is ready it needs a moment to see that the board is empty. No need to ask for anything yet. */
export const SETTLE_MS = 2000;

export interface CountingText {
  status: string;
  line?: string;
  /** Darts don't count now. */
  unsure?: true;
}

/**
 * What the page says during a game: whether a dart counts now, and if not, why. Null when the camera has a problem, which
 * says it all. `waiting`: it hasn't seen an empty board yet (see EmptyFirst). `settling`: it only just started to look.
 * `darts`: how many the turn has in the score. `over`: nothing can be added to it.
 */
export function countingText({
  status,
  waiting,
  settling,
  darts,
  over,
}: {
  status: ShownStatus;
  waiting: boolean;
  settling: boolean;
  darts: number;
  over: boolean;
}): CountingText | null {
  if (status === "starting" || (status === "ready" && waiting && settling))
    return { status: "Starting", line: "Darts don't count yet.", unsure: true };
  if (status !== "ready") return null;
  if (waiting) {
    if (over || darts >= 3) return { status: "Take the darts out", line: "Then the camera counts.", unsure: true };
    if (darts === 0) return { status: "Take old darts out", line: "Tap new ones below.", unsure: true };
    // Not to take them out: that ends the turn, and the rest of it would be lost.
    return { status: "Tap this turn", line: "The camera counts the next one.", unsure: true };
  }
  return { status: "Counting darts" };
}

/** True once `ms` have passed for this key, counting only the time while `runs`. Another key starts again. */
export function useAfter(key: string | null, ms: number, runs = true): boolean {
  const [done, setDone] = useState<string | null>(null);
  const left = useRef<{ key: string; ms: number } | null>(null);
  useEffect(() => {
    if (key === null || !runs) return;
    const wait = left.current?.key === key ? left.current.ms : ms;
    const since = performance.now();
    const timer = setTimeout(() => setDone(key), wait);
    return () => {
      clearTimeout(timer);
      left.current = { key, ms: Math.max(0, wait - (performance.now() - since)) };
    };
  }, [key, ms, runs]);
  return key !== null && done === key;
}
