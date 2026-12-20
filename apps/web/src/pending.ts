import { fromSnapshot, type GameSnapshot } from "@knurl/protocol";
import { windowState, type Dart, type GameState } from "@knurl/rules";

/** Where a queued command was meant to go: the game, and the turn and darts in it when it was made. */
export interface Expect {
  game: string;
  turn: number;
  darts: number;
  /** The op of the command this one was queued after: the server refuses it unless that one was applied. */
  after?: string;
}

/** A throw or takeout on its way to the server: sent but not yet seen applied, or kept while offline. */
export type QueuedCommand =
  | { type: "throw"; id: string; op: string; dart: Dart; expect: Expect }
  | { type: "takeout"; id: string; op: string; expect: Expect };

/**
 * The game as it will be once the queued commands are applied in order, as the server will apply them,
 * and which darts in it are still waiting. Commands for another game are left out.
 */
export function withPending(snapshot: GameSnapshot, pending: readonly QueuedCommand[]) {
  const window = fromSnapshot(snapshot);
  const mine = pending.filter((c) => c.expect.game === snapshot.id);
  if (mine.length === 0) return { game: windowState(window), waiting: () => false };
  const turns = window.turns.map((t) => [...t]);
  for (const c of mine) {
    if (c.type === "throw") turns[turns.length - 1]!.push(c.dart);
    else turns.push([]);
  }
  const game = windowState({ ...window, turns });
  const serverTurn = snapshot.summary.turnIndex;
  const serverDarts = snapshot.turns[snapshot.turns.length - 1]?.length ?? 0;
  const waiting = (turn: number, index: number) => turn > serverTurn || (turn === serverTurn && index >= serverDarts);
  return { game, waiting };
}

/** Where the next command goes, in the game as it will be. */
export function expectFrom(gameId: string, game: GameState): Expect {
  return { game: gameId, turn: game.turnIndex, darts: game.turns[game.turns.length - 1]!.darts.length };
}

/** The darts and Nexts of some queued commands, by name: "T20, S5 and Next player". */
export function listQueued(commands: readonly QueuedCommand[]): string {
  const darts = commands.flatMap((c) => (c.type === "throw" ? [c.dart.segment] : []));
  return joinParts(darts.join(", "), commands.length - darts.length);
}

/** How many darts and Nexts are queued: "2 darts and Next player". */
export function countQueued(commands: readonly QueuedCommand[]): string {
  const darts = commands.filter((c) => c.type === "throw").length;
  return joinParts(darts === 0 ? "" : darts === 1 ? "1 dart" : `${darts} darts`, commands.length - darts);
}

function joinParts(darts: string, nexts: number): string {
  const next = nexts === 0 ? "" : nexts === 1 ? "Next player" : `Next player ${nexts}×`;
  return [darts, next].filter(Boolean).join(" and ");
}
