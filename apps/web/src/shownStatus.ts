import type { DetectorStatus } from "@knurl/protocol/detector";
import { useEffect, useState } from "react";

/** What the camera page says about the camera. `unavailable`: no permission, no camera or no HTTPS. */
export type ShownStatus = DetectorStatus | "unavailable";

/**
 * The detector says for every single frame whether it sees the board, so someone walking past would make "Board not
 * in view" flash. Only this page waits: the room and the log get every change.
 */
export const LOST_WHILE_AIMING_MS = 1000;
/** Longer during a game: people stand in front of the board to pull out their darts. */
export const LOST_IN_GAME_MS = 5000;

/** `lostFor`: how long the board has been out of view, at least. `before`: the status before that. */
export function shownStatus(
  now: DetectorStatus,
  before: DetectorStatus,
  lostFor: number,
  playing: boolean,
): DetectorStatus {
  if (now !== "no-board" || lostFor >= (playing ? LOST_IN_GAME_MS : LOST_WHILE_AIMING_MS)) return now;
  // After a problem there is nothing good to keep showing.
  return before === "ready" || before === "starting" ? before : now;
}

export function useShownStatus(now: DetectorStatus, playing: boolean): DetectorStatus {
  const [before, setBefore] = useState(now);
  const [lostFor, setLostFor] = useState(0);
  if (now !== "no-board" && before !== now) setBefore(now);
  useEffect(() => {
    if (now !== "no-board") return;
    const timers = [LOST_WHILE_AIMING_MS, LOST_IN_GAME_MS].map((ms) => setTimeout(() => setLostFor(ms), ms));
    return () => {
      timers.forEach(clearTimeout);
      setLostFor(0);
    };
  }, [now]);
  return shownStatus(now, before, lostFor, playing);
}
