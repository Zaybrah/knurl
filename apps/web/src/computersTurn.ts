import { isComputer, type GameState } from "@knurl/rules";

/** Whether the computer is up. Nothing that a person or a camera does counts then. Also after a leg that it won. */
export const isComputersTurn = (game: Pick<GameState, "finished" | "currentPlayer" | "log">): boolean =>
  !game.finished && isComputer(game.log.config, game.currentPlayer);

/**
 * `throws`: people wait for it. `waits`: it waits until the darts of the turn before are out. `won`: it won a leg, and
 * waits for someone to start the next one.
 */
export type ComputersTurn = "throws" | "waits" | "won";

/** `waitsForDarts`: the turn that hasn't begun, as the server says. */
export function computersTurn(
  game: Pick<GameState, "finished" | "currentPlayer" | "log" | "legWinner" | "turnIndex"> | null,
  waitsForDarts: number | null,
): ComputersTurn | null {
  if (!game || !isComputersTurn(game)) return null;
  if (game.legWinner !== null) return "won";
  return waitsForDarts === game.turnIndex ? "waits" : "throws";
}

/** What the camera phone says in it. */
export const COMPUTERS_TURN: Record<ComputersTurn, { status: string; line?: string }> = {
  throws: { status: "Wait to throw", line: "The computer throws. Darts don't count now." },
  waits: { status: "Take the darts out" },
  won: { status: "Leg over", line: "Press Next leg to go on." },
};

/** So long after Next leg, the button in its place does nothing: the second tap of two would end the first turn. */
export const DOUBLE_TAP_MS = 700;

export function doubleTap(now: () => number = () => performance.now()) {
  let since = -Infinity;
  return {
    /** Next leg made way for the other button. */
    begins: () => void (since = now()),
    isOver: () => now() - since >= DOUBLE_TAP_MS,
  };
}
