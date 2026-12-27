import type { GameState } from "@knurl/rules";
import { cameraSays, type ComputersTurn } from "./computersTurn";
import { currentTurn } from "./format";

/** What to do now, beside the name on the TV. `news`: what the cameras ask of people goes before that. */
export const turnState = (game: GameState, thrown: number, news: string | null) =>
  news ?? (game.turnClosed ? "Take the darts out" : `Dart ${thrown + 1} of 3`);

/** The same in X01 and Cricket, where the computer (see computersTurn) can be up. Its darts aren't in the board. */
export function matchState(
  game: GameState,
  news: string | null,
  computer: ComputersTurn | null,
): { text: string; is: "bad" | "next" | null } {
  const current = currentTurn(game);
  const { players } = game.log.config;
  if (computer && computer !== "throws") return { text: cameraSays(computer, players.length).status, is: null };
  if (current.bust && !news) return { text: "Bust", is: "bad" };
  if (computer && game.turnClosed && !news) {
    return { text: `Next: ${players[(game.currentPlayer + 1) % players.length]}`, is: "next" };
  }
  return { text: turnState(game, current.darts.length, news), is: null };
}
