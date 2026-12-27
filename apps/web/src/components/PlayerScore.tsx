import type { GameState } from "@knurl/rules";
import { Score } from "@knurl/ui";
import { scoreOf } from "../format";
import { isPractice, practiceLabel, practiceValue } from "../practice";

/** A player's score on a phone: what is left, the points, or how far the practice game is. */
export function PlayerScore({
  game,
  player: p = game.currentPlayer,
}: {
  game: GameState;
  player?: number | undefined;
}) {
  const name = game.log.config.players[p];
  if (isPractice(game)) return <Score size="phone" value={practiceValue(game, p)} label={practiceLabel(game, p)} />;
  const score = scoreOf(game, p);
  return (
    <Score
      size="phone"
      value={score}
      label={game.kind === "x01" ? `${name}, ${score} left` : `${name}, ${score} points`}
    />
  );
}
