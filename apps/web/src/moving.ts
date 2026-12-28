import type { Role } from "@knurl/protocol";
import { homeOf, keepHome, keepMatchKey, knownBoard, offerKey } from "./matchKey";

/** Where this device goes, and what it says meanwhile. */
export interface Move {
  room: string;
  text: string;
  /** What it says there. */
  arrived?: string;
}

/** The first home plays in another room now: that of a match, or its own one again. */
interface Sent {
  room?: string | undefined;
  key?: string | undefined;
}

/** `room`: where it is now. `justCame`: it came to the own room while the others were in the match already. */
export function moveFor({ room: to, key }: Sent, room: string, role: Role, justCame: boolean): Move | null {
  if (to === undefined) {
    const home = homeOf(room);
    // One that didn't come from there can't know where that is.
    return home ? { room: home, text: "Back to your own room…", arrived: "You're back in your own room." } : null;
  }
  // The answer to a question for a board of this room.
  if (to === room || key === undefined) return null;
  keepHome(to, room);
  const board = knownBoard(to);
  // A screen only shows the score. A phone can stand at the other board, and one that was asked keeps what it said.
  if (role === "scoreboard" || board === 1) keepMatchKey(to, key);
  else if (board === undefined) offerKey(to, key);
  return {
    room: to,
    text: justCame ? "This room is playing from two homes. Going there…" : "Going to the match room…",
  };
}

/**
 * Whether it stays in the room of the match while the first home went home: a device of that home that came in with the QR
 * code there doesn't know where that is.
 */
export const staysBehind = ({ room: to }: Sent, room: string, board: number | undefined): boolean =>
  to === undefined && board === 1 && homeOf(room) === undefined;

/** The way out of a match that is over, or null when this browser didn't come from the first home's own room. */
export function wayBack(room: string): Move | null {
  const home = homeOf(room);
  return home
    ? { room: home, text: "Back to your own room…", arrived: "The match room is closed. You're back in your own room." }
    : null;
}

/** So long the page says where it goes, or it would jump without a reason. */
export const MOVES_MS = 1000;
/** And so long it says there that it has arrived. */
export const ARRIVED_MS = 10_000;

let last: { room: string; text: string; at: number } | null = null;
export function arrives({ room, arrived }: Move, at: number): void {
  last = arrived ? { room, text: arrived, at } : null;
}
/** What to say in a room that this device came to just now. */
export const arrivedIn = (room: string, at: number): string | null =>
  last && last.room === room && at - last.at < ARRIVED_MS ? last.text : null;
