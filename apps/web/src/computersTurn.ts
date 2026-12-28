import { isComputer, MAX_TURNS_PER_GAME, maxTurnsPerLeg, type GameState } from "@knurl/rules";

/** Whether the computer is up. Nothing that a person or a camera does counts then. Also after a leg that it won. */
export const isComputersTurn = (game: Pick<GameState, "finished" | "currentPlayer" | "log">): boolean =>
  !game.finished && isComputer(game.log.config, game.currentPlayer);

/**
 * `throws`: people wait for it. `waits`: it waits until the darts of the turn before are out. `won`: it won a leg, and
 * waits for someone to start the next one. `leg-full`, `match-full`: there can't be another turn, so nobody is up after it.
 */
export type ComputersTurn = "throws" | "waits" | "won" | "leg-full" | "match-full";

/** `waitsForDarts`: the turn that hasn't begun, as the server says. */
export function computersTurn(
  game: Pick<
    GameState,
    "finished" | "currentPlayer" | "log" | "legWinner" | "turnIndex" | "turnClosed" | "legStartTurn"
  > | null,
  waitsForDarts: number | null,
): ComputersTurn | null {
  if (!game || !isComputersTurn(game)) return null;
  if (game.turnClosed && game.turnIndex + 1 >= MAX_TURNS_PER_GAME) return "match-full";
  if (game.legWinner !== null) return "won";
  const max = maxTurnsPerLeg(game.log.config.players.length);
  if (game.turnClosed && game.turnIndex - game.legStartTurn + 1 >= max) return "leg-full";
  return waitsForDarts === game.turnIndex ? "waits" : "throws";
}

const MATCH_TURNS = MAX_TURNS_PER_GAME.toLocaleString("en");

/** What the camera phone says in it. `players`: how many play, which says how long a leg can be. */
export const cameraSays = (computer: ComputersTurn, players: number): { status: string; line: string } =>
  CAMERA(players)[computer];
const CAMERA = (players: number): Record<ComputersTurn, { status: string; line: string }> => ({
  throws: { status: "Wait to throw", line: "The computer throws. Darts don't count now." },
  // One line at 320 px, below a status that takes two.
  waits: { status: "Take the darts out", line: "The computer waits." },
  won: { status: "Leg over", line: "Press Next leg to go on." },
  "leg-full": { status: "Leg too long", line: `It has ${maxTurnsPerLeg(players)} turns. End the game on a remote.` },
  "match-full": { status: "Match too long", line: `It has ${MATCH_TURNS} turns. End the game on a remote.` },
});

/** What the remote says in it. After a leg it says who won, as always. */
export const remoteSays = (computer: Exclude<ComputersTurn, "won">, players: number): string =>
  REMOTE(players)[computer];
const REMOTE = (players: number): Record<Exclude<ComputersTurn, "won">, string> => ({
  throws: "The computer is throwing. Wait until it's your turn.",
  waits: "Take the darts out. Are they out? Press Next player.",
  "leg-full": `This leg has reached ${maxTurnsPerLeg(players)} turns. End the game under Game options.`,
  "match-full": `This match has reached ${MATCH_TURNS} turns. End the game under Game options.`,
});

/** So long after Next leg, the button in its place does nothing: the second tap of two would end the first turn. */
export const DOUBLE_TAP_MS = 700;

/** Begin it in a layout effect: an ordinary one comes after the button is drawn, and a tap in between would count. */
export function doubleTap(now: () => number = () => performance.now()) {
  let since = -Infinity;
  return {
    /** Next leg made way for the other button. */
    begins: () => void (since = now()),
    isOver: () => now() - since >= DOUBLE_TAP_MS,
  };
}
