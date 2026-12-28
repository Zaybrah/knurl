import { TurnTracker } from "@knurl/protocol/detector";
import type { Seen, Tip } from "./format";

/**
 * More than the page needs to be sure of a dart, and to take the board as it hangs there. After as many looks at an empty
 * board, a tip outside the double ring isn't print but a dart that missed.
 */
const LOOKS = 10;

/**
 * The tips that the camera page would count as darts, in the order in which it counts them. It uses the page's own rules,
 * as if a phone looks at an empty board and then a while at this picture. What the page learns from a real empty board, such
 * as where a logo is, isn't in it.
 */
export function countedByPage(seen: Seen): Tip[] {
  if (!seen.boardFound) return [];
  const tracker = new TurnTracker();
  const look = (tips: Tip[]) =>
    tracker.update({ boardFound: true, darts: tips.filter((t) => t.isDart), others: tips.filter((t) => !t.isDart) });
  for (let i = 0; i < LOOKS; i++) look([]);
  return Array.from({ length: LOOKS }, () => look(seen.tips))
    .flat()
    .flatMap((e) =>
      e.type === "dart" ? seen.tips.filter((t) => t.boardX === e.dart.x && t.boardY === e.dart.y).slice(0, 1) : [],
    );
}
