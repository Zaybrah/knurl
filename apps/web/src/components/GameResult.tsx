import type { GameState } from "@knurl/rules";
import { gameResult } from "../practice";

/**
 * A finished game's headline in two lines: who (the winner, or the players who tie), small and cut short
 * when long, then what happened, big and on one line. It reads as one sentence ("Ann checked out 9 of 10")
 * for screen readers and tests.
 */
export function GameResult({
  game,
  legs = false,
  as: Tag = "h1",
  className,
}: {
  game: GameState;
  /** Add the legs score to a match ("wins, 3 legs to 1"). */
  legs?: boolean;
  as?: "h1" | "h2";
  className?: string;
}) {
  const { who, what } = gameResult(game, legs);
  return (
    <Tag className={`game-result${className ? ` ${className}` : ""}`} data-testid="winner">
      <span className="game-result__who">{who}</span> <span className="game-result__what">{what}</span>
    </Tag>
  );
}
