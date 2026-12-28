import { fromSnapshot, type GameSnapshot } from "@knurl/protocol";
import type { CameraView } from "./cameraView";
import { isAway } from "./elsewhere";
import {
  computerOf,
  dartsIn,
  turnDarts,
  windowState,
  type Dart,
  type EnteredVisit,
  type GameState,
} from "@knurl/rules";

/** Where a queued command was meant to go: the game, and the turn and darts in it when it was made. */
export interface Expect {
  game: string;
  turn: number;
  darts: number;
  /** The op of the command this one was queued after: the server refuses it unless that one was applied. */
  after?: string;
}

/** What goes into the queue: a dart, a visit entered as a total, or a Next. */
export type QueueInput =
  /**
   * `source`: a detector's id, for throws it reported (defaults to "manual"). `view`: which camera saw it, so the
   * server counts a dart once when several cameras watch.
   */
  | { type: "throw"; dart: Dart & { confidence?: number }; source?: string; view?: CameraView }
  | { type: "visit"; visit: EnteredVisit }
  | { type: "takeout"; view?: CameraView };

/** A throw, visit or takeout on its way to the server: sent but not yet seen applied, or kept while offline. */
export type QueuedCommand = QueueInput & { id: string; op: string; expect: Expect };

/**
 * The game as it will be once the queued commands are applied in order, as the server will apply them,
 * and which darts in it are still waiting. Commands for another game are left out, and so is what changes nothing because
 * the computer or the other home is up: only a person starts the next leg after they won one. `board`: where this device is. And so is a camera's takeout of darts from an
 * earlier turn, which doesn't end an unfinished one.
 */
export function withPending(snapshot: GameSnapshot, pending: readonly QueuedCommand[], board?: number) {
  const window = fromSnapshot(snapshot);
  const mine = pending.filter((c) => c.expect.game === snapshot.id);
  if (mine.length === 0) return { game: windowState(window), waiting: () => false };
  const turns = [...window.turns];
  const hasOthers = computerOf(snapshot.config) !== undefined || snapshot.config.boards !== undefined;
  for (const c of mine) {
    const now = hasOthers && windowState({ ...window, turns });
    if (now && isAway(now, board) && (c.type !== "takeout" || c.view || now.legWinner === null)) continue;
    if (c.type === "takeout" && c.view?.over && !windowState({ ...window, turns }).turnClosed) continue;
    const last = turns.length - 1;
    const current = turns[last]!;
    // A dart after an entered visit, or a visit after darts, is refused by the server: left out here too.
    if (c.type === "throw") {
      if (Array.isArray(current)) turns[last] = [...current, c.dart];
    } else if (c.type === "visit") {
      if (dartsIn(current) === 0) turns[last] = c.visit;
    } else turns.push([]);
  }
  const game = windowState({ ...window, turns });
  const serverTurn = snapshot.summary.turnIndex;
  const serverLast = snapshot.turns[snapshot.turns.length - 1];
  const serverDarts = serverLast ? dartsIn(serverLast) : 0;
  const waiting = (turn: number, index: number) => turn > serverTurn || (turn === serverTurn && index >= serverDarts);
  return { game, waiting };
}

/** Where the next command goes, in the game as it will be. */
export function expectFrom(gameId: string, game: GameState): Expect {
  return { game: gameId, turn: game.turnIndex, darts: turnDarts(game.turns[game.turns.length - 1]!) };
}

const visitName = (v: EnteredVisit) => (v.bust ? "Bust" : `visit of ${v.total}`);

/** The darts, visits and Nexts of some queued commands, by name: "T20, S5 and Next player". */
export function listQueued(commands: readonly QueuedCommand[]): string {
  const named = commands.flatMap((c) =>
    c.type === "throw" ? [c.dart.segment] : c.type === "visit" ? [visitName(c.visit)] : [],
  );
  return joinParts(named.join(", "), commands.length - named.length);
}

/** How many darts, visits and Nexts are queued: "2 darts and Next player". */
export function countQueued(commands: readonly QueuedCommand[]): string {
  const darts = commands.filter((c) => c.type === "throw").length;
  const visits = commands.filter((c) => c.type === "visit").length;
  const parts = [
    darts === 0 ? "" : darts === 1 ? "1 dart" : `${darts} darts`,
    visits === 0 ? "" : visits === 1 ? "1 visit" : `${visits} visits`,
  ].filter(Boolean);
  return joinParts(parts.join(", "), commands.length - darts - visits);
}

function joinParts(items: string, nexts: number): string {
  const next = nexts === 0 ? "" : nexts === 1 ? "Next player" : `Next player ${nexts}×`;
  return [items, next].filter(Boolean).join(" and ");
}
