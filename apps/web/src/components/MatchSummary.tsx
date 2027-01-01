import {
  gameTie,
  hasWinner,
  isComputer,
  playerStats,
  type GameState,
  type HeatPoint,
  type PlayerStats,
} from "@knurl/rules";
import { Board } from "@knurl/ui";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { throwsForBull } from "../bullTexts";
import { currentTurn, oneDecimal } from "../format";
import { turnsOf } from "../practice";
import { GameResult } from "./GameResult";
import { PracticeList } from "./PracticeList";
import { hasList, rematchText, weakestNow } from "../practiceList";
import { statsPath } from "../routes";

/** End-of-game results: one row per player, with the basis of every rate shown. */
export function MatchSummary({ game, gameId, code }: { game: GameState; gameId: string; code: string }) {
  const stats = playerStats(game);
  const x01 = game.kind === "x01";
  const match = game.legsToWin > 1;
  // On a small TV the last ones would fall off the screen, and beside the picture of the darts no name would fit. X01 has
  // the most columns: there its headers take two lines beside it, so that three players are too many already.
  const isFull = stats.length > (x01 ? 2 : 3);
  const allHeat = useMatchHeat(code, gameId, game, !isFull) ?? stats.flatMap((s) => s.heat);
  const heat = isFull ? [] : allHeat;
  const top = gameTie(game)?.players ?? [game.winner];
  if (hasList(game)) {
    const weakest = weakestNow(game);
    return (
      <div className={`tv-won tv-won--list${isFull ? " is-full" : ""}`}>
        <section aria-label="Result">
          <span className="tv-state">Game over</span>
          <GameResult game={game} />
          <PracticeList game={game} code={code} top={hasWinner(game.log.config) ? top : []} />
          <p className="tv-text tv-won__next">
            {weakest !== null && <span data-testid="weakest-now">{weakest} </span>}
            {rematchText(game)}
          </p>
        </section>
      </div>
    );
  }
  return (
    <div className={`tv-won${isFull ? " tv-won--list is-full" : ""}`}>
      <section aria-label="Result">
        <span className="tv-state">{match ? "Match over" : "Game over"}</span>
        <GameResult game={game} legs />
        <table className="tv-table" aria-label="Game stats">
          <thead>
            <tr>
              <th>Player</th>
              {match && <th>Legs</th>}
              {game.kind !== "scoring" && <th>Darts</th>}
              {x01 ? (
                <>
                  <th>3-dart avg</th>
                  <th>First 9</th>
                  <th>Checkout %</th>
                  <th>Best visit</th>
                  <th>180s</th>
                </>
              ) : game.kind === "cricket" ? (
                <>
                  <th>Marks per round</th>
                  <th>Points</th>
                </>
              ) : game.kind === "scoring" ? (
                <>
                  <th>Score</th>
                  <th>Average</th>
                  <th>Best turn</th>
                  <th>100 or more</th>
                </>
              ) : (
                <>
                  <th>Hits</th>
                  <th>Hit rate</th>
                  {game.kind === "bobs27" && (
                    <>
                      <th>Score</th>
                      <th>Best round</th>
                    </>
                  )}
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {stats.map((s) => (
              <tr key={s.player} className={top.includes(s.player) ? "is-winner" : undefined}>
                <td>
                  {isComputer(game.log.config, s.player) ? (
                    s.name
                  ) : (
                    <Link href={statsPath(code, s.name)}>{s.name}</Link>
                  )}
                </td>
                {match && <td data-testid={`legs-${s.player}`}>{s.legsWon}</td>}
                {game.kind !== "scoring" && <td>{s.darts}</td>}
                {x01 ? (
                  <>
                    <td data-testid={`avg-${s.player}`}>{oneDecimal(s.threeDartAverage)}</td>
                    <td>{oneDecimal(s.firstNineAverage)}</td>
                    <td data-testid={`checkout-${s.player}`}>
                      {s.checkoutRate === null ? (
                        "–"
                      ) : (
                        <>
                          {Math.round(s.checkoutRate * 100)}% <small>{`${s.checkouts}/${s.checkoutAttempts}`}</small>
                        </>
                      )}
                    </td>
                    <td>{s.highestTurn}</td>
                    <td>{s.maxes}</td>
                  </>
                ) : game.kind === "cricket" ? (
                  <>
                    <td>{s.marksPerRound.toFixed(2)}</td>
                    <td>{s.points}</td>
                  </>
                ) : game.kind === "scoring" ? (
                  <>
                    <td data-testid={`score-${s.player}`}>{s.points}</td>
                    <td>{oneDecimal(turnsOf(game, s.player).average)}</td>
                    <td>{turnsOf(game, s.player).best}</td>
                    <td>{turnsOf(game, s.player).tons}</td>
                  </>
                ) : (
                  <>
                    <td data-testid={`hits-${s.player}`}>{s.marks}</td>
                    <td>{s.darts ? `${Math.round((s.marks / s.darts) * 100)}%` : "–"}</td>
                    {game.kind === "bobs27" && (
                      <>
                        <td data-testid={`score-${s.player}`}>{s.points}</td>
                        <td>{s.highestTurn > 0 ? `+${s.highestTurn}` : s.highestTurn}</td>
                      </>
                    )}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="tv-text tv-won__next">
          {game.log.config.players.length > 1
            ? `In a rematch, ${throwsForBull(game.log.config) ? "you throw for the bull" : `${game.log.config.players[1]} throws`} first.`
            : "Rematch to play the same game again."}
        </p>
      </section>
      {heat.length > 0 && (
        <figure style={{ margin: 0 }}>
          <Board quiet numbers={false} heat={heat} label={`Heatmap of ${heat.length} darts`} />
          <figcaption className="tv-label">Where the darts landed</figcaption>
        </figure>
      )}
    </div>
  );
}

/**
 * The state only holds the last leg's darts, so for a match the heatmap of every leg comes from the
 * server. Null until it arrives (or for a single leg, or if it fails): then the last leg's darts are used.
 */
function useMatchHeat(code: string, gameId: string, game: GameState, isShown: boolean): HeatPoint[] | null {
  const [heat, setHeat] = useState<{ key: string; points: HeatPoint[] } | null>(null);
  // An undo after the match ended can lead to a different finish, so the key includes the final turn.
  const key = `${gameId}:${game.turnIndex}:${currentTurn(game).darts.length}`;
  const wanted = isShown && game.legsToWin > 1;
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    fetch(`/api/rooms/${encodeURIComponent(code)}/games/${encodeURIComponent(gameId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ stats: PlayerStats[] }>) : null))
      .then(
        (r) => r && !cancelled && setHeat({ key, points: r.stats.flatMap((s) => s.heat) }),
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [code, gameId, key, wanted]);
  return wanted && heat?.key === key ? heat.points : null;
}
