import type { GameSnapshot } from "@knurl/protocol";
import { isComputer, type GameState, type TurnSummary } from "@knurl/rules";
import { lastVisitOf } from "./components/LastVisit";
import { currentTurn } from "./format";

export type TakenBack =
  /** The last dart of the visit that is on. */
  | { what: "dart"; turn: TurnSummary }
  /** The total of this visit, or of the one before, with the Next that came with it. */
  | { what: "total"; turn: TurnSummary; withNext: boolean }
  /** Only the Next, and all that the computer threw since: this player goes on. */
  | { what: "next"; player: number };

/**
 * What Undo takes back, as the server does it: nothing of the computer by itself. Null when there is nothing. `totals`:
 * people enter totals, and a Next comes with each. `legs`: those before this one.
 */
export function takenBack(game: GameState, totals: boolean, legs: GameSnapshot["legs"]): TakenBack | null {
  const { config } = game.log;
  const current = currentTurn(game);
  if (!isComputer(config, current.player)) {
    if (current.entered) return { what: "total", turn: current, withNext: false };
    if (current.darts.length > 0) return { what: "dart", turn: current };
  }
  const last = lastVisitOf(game);
  if (last) {
    return totals && last.entered
      ? { what: "total", turn: last, withNext: true }
      : { what: "next", player: last.player };
  }
  // Nobody has thrown in this leg yet. The computer can have won the one before it in its first turn, and then that says
  // nothing either.
  for (const { winner, turns } of legs.toReversed()) {
    if (!isComputer(config, winner)) return { what: "next", player: winner };
    if (turns > 1) return { what: "next", player: (winner + config.players.length - 1) % config.players.length };
  }
  return null;
}
