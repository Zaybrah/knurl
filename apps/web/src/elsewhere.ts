import type { ServerMessage } from "@knurl/protocol";
import type { GameState } from "@knurl/rules";
import { isComputersTurn } from "./computersTurn";

type Turn = Pick<GameState, "finished" | "currentPlayer" | "log">;
type Held = Extract<ServerMessage, { type: "state" }>["held"];

/** Whether the other home is up, in a match between two. A device without a board has no turn at all. */
export const isElsewhere = ({ finished, currentPlayer, log }: Turn, board: number | undefined): boolean =>
  !finished && log.config.boards !== undefined && log.config.boards[currentPlayer] !== board;

/** Nothing that people or a camera do at this board counts now. */
export const isAway = (game: Turn, board: number | undefined): boolean =>
  isComputersTurn(game) || isElsewhere(game, board);

/**
 * What the camera phone says while the other home is up. `held`: what waits here for the next turn. `dartsLeft`: a camera
 * at this board still sees the darts of the last one.
 */
export function elsewhereSays({
  board,
  held,
  dartsLeft,
}: {
  board: number | undefined;
  held: Held | null;
  dartsLeft: boolean;
}): { status: string; line?: string } {
  if (board === undefined) return { status: "Not counting yet", line: "Choose your board first." };
  if (held) {
    if (held.complete || held.darts >= 3) return { status: WAIT, line: "Your turn is already entered." };
    const darts = held.darts === 1 ? "Your dart counts" : `Your ${held.darts} darts count`;
    return { status: WAIT, line: `${darts} when you're up.` };
  }
  if (dartsLeft) return { status: "Take the darts out" };
  return { status: WAIT, line: "Darts here don't count now." };
}
const WAIT = "Wait to throw";
/** The other home won it. */
export const LEG_OVER = { status: "Leg over", line: "Press Next leg to go on." };
