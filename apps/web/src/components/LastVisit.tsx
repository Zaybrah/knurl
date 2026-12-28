import { isComputer, type GameState, type TurnSummary } from "@knurl/rules";
import { DartSlots } from "@knurl/ui";
import type { ComponentProps } from "react";
import { isOwn } from "../homes";

/**
 * The last visit before this one that a person threw: the one that people may want to correct. The computer's darts can't
 * be, nor those of the other home: `board` says which one this is. Undefined when the state doesn't hold it, in the first
 * visit after a leg that the computer won.
 */
export function lastVisitOf(game: GameState, board?: number): TurnSummary | undefined {
  // A new leg has only its own turns, and the one that ended the leg before it.
  const before = game.turns.length > 1 ? game.turns.slice(0, -1) : [game.previousTurn];
  return before.findLast((t) => t && !isComputer(game.log.config, t.player) && isOwn(game, t, board)) ?? undefined;
}

/** That visit on the remote, with its darts to tap on. Always the same height. */
export function LastVisit({
  game,
  visit,
  ...slots
}: {
  game: GameState;
  /** See lastVisitOf. */
  visit: TurnSummary | undefined;
} & Pick<ComponentProps<typeof DartSlots>, "darts" | "total" | "selected" | "onSlotClick">) {
  const name = visit && game.log.config.players[visit.player];
  return (
    <div className="last-visit">
      {visit ? (
        <>
          <span className="label">Last visit · {name}</span>
          <DartSlots {...slots} label={`Last visit, ${name}`} />
        </>
      ) : (
        <span className="label">First visit of the {game.previousTurn ? "leg" : "game"}</span>
      )}
    </div>
  );
}
