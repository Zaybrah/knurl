import { isComputer, type GameState, type Segment } from "@knurl/rules";
import { turnAt } from "./format";
import type { QueuedCommand } from "./pending";

/** Darts that waited for a connection, and that the server then refused. */
export interface NotAdded {
  game: string;
  /** `nth`: which dart of its turn it was, with those that were in the score before the connection went. */
  darts: readonly { segment: Segment; turn: number; nth: number }[];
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
    const { game, turn, darts } = c.expect;
    const dart = { segment: c.dart.segment, turn, nth: darts + 1 };
    return { game, darts: [...(now?.game === game ? now.darts : []), dart] };
  }, before);
}

/**
 * The refused darts of the turns that have fewer darts in the score than the camera saw. The others people entered
 * themselves meanwhile. When a turn isn't in the state any more nobody knows, so then they are here too. Null without any.
 */
export function stillMissing({ darts }: NotAdded, game: GameState): Segment[] | null {
  // A Next fills in misses, so a turn that is over lacks none of those.
  const matters = (d: { segment: Segment }, turn: number) => turn >= game.turnIndex || d.segment !== "MISS";
  const lacksSome = (turn: number) => {
    const mine = darts.filter((d) => d.turn === turn);
    const its = turnAt(game, turn);
    // Nobody throws for the computer: they were thrown in the turn after it, which only this page didn't know.
    const isComputers = its !== undefined && isComputer(game.log.config, its.player);
    const inScore = isComputers ? turnAt(game, turn + 1) : its;
    if (!inScore) return true;
    // A Next fills in what wasn't thrown. Without that, or in a turn that is on, a total, a bust or a win made it complete.
    const isComplete = inScore.turn === game.turnIndex ? game.turnClosed : inScore.darts.every((d) => !d.auto);
    const nths = mine.map((d) => d.nth);
    const before = isComputers ? 0 : Math.min(...nths) - 1;
    const misses = mine.filter((d) => !matters(d, inScore.turn)).length;
    const saw = (isComputers ? mine.length : Math.max(...nths) - before) - misses;
    const since = inScore.darts.filter((d) => !d.auto).slice(before);
    return !isComplete && since.filter((d) => matters(d, inScore.turn)).length < saw;
  };
  const missing = darts.filter((d) => matters(d, d.turn) && lacksSome(d.turn)).map((d) => d.segment);
  return missing.length > 0 ? missing : null;
}

const nameOf = (segment: Segment) => (segment === "MISS" ? "Miss" : segment);

/** Four names don't fit beside the picture. */
export const notAddedText = (darts: readonly Segment[]) => ({
  status: "Not added",
  line: `${darts.length > 3 ? `${darts.length} darts` : darts.map(nameOf).join(", ")}. Check the score.`,
  always: true as const,
});
