import type { Segment } from "@knurl/rules";
import type { QueuedCommand } from "./pending";

/** Darts that waited for a connection, and that the server then refused: they aren't in the score. */
export interface NotAdded {
  game: string;
  darts: readonly Segment[];
}

/** So long the page says it: nobody holds a camera phone. */
export const NOT_ADDED_MS = 20_000;

/**
 * `before`: what the page still has to say, or is saying. `refused`: what the server didn't take. A dart that didn't wait
 * was refused because somebody tapped it just before, so it is in the score.
 */
export function notAddedAfter(
  before: NotAdded | null,
  refused: readonly { command: QueuedCommand; waited?: true }[],
): NotAdded | null {
  return refused.reduce<NotAdded | null>((now, { command: c, waited }) => {
    if (!waited || c.type !== "throw") return now;
    const { game } = c.expect;
    return { game, darts: [...(now?.game === game ? now.darts : []), c.dart.segment] };
  }, before);
}

const nameOf = (segment: Segment) => (segment === "MISS" ? "Miss" : segment);

/** Four names don't fit beside the picture. */
export const notAddedText = (darts: readonly Segment[]) => ({
  status: "Not added",
  line: `${darts.length > 3 ? `${darts.length} darts` : darts.map(nameOf).join(", ")}. Check the score.`,
});
