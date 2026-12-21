import { gameTie, playerStats, type GameState, type HeatPoint, type PlayerStats } from "@knurl/rules";
import { Board } from "@knurl/ui";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { currentTurn, oneDecimal } from "../format";
import { isPractice, practiceResult } from "../practice";
import { statsPath } from "../routes";

/** End-of-game results: one row per player, with the basis of every rate shown. */
export function MatchSummary({ game, gameId, code }: { game: GameState; gameId: string; code: string }) {
  const stats = playerStats(game);
  const x01 = game.kind === "x01";
  const match = game.legsToWin > 1;
  const heat = useMatchHeat(gameId, game) ?? stats.flatMap((s) => s.heat);
  const won = game.legsWon[game.winner!]!;
  const best = Math.max(0, ...game.legsWon.filter((_, i) => i !== game.winner));
  const top = gameTie(game)?.players ?? [game.winner];
  return (
    <div className="tv-won">
      <section aria-label="Result">
        <span className="tv-state">{match ? "Match over" : "Game over"}</span>
        <h1 data-testid="winner">
          {isPractice(game) && !match
            ? practiceResult(game)
            : `${game.log.config.players[game.winner!]} wins${match ? `, ${won} ${won === 1 ? "leg" : "legs"} to ${best}` : ""}`}
        </h1>
        <table className="tv-table" aria-label="Game stats">
          <thead>
            <tr>
              <th>Player</th>
              {match && <th>Legs</th>}
              <th>Darts</th>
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
              ) : game.kind === "checkout" ? (
                <>
                  <th>Checkouts</th>
                  <th>At a finishing double</th>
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
                  <Link href={statsPath(code, s.name)}>{s.name}</Link>
                </td>
                {match && <td data-testid={`legs-${s.player}`}>{s.legsWon}</td>}
                <td>{s.darts}</td>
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
                ) : game.kind === "checkout" ? (
                  <>
                    <td data-testid={`checkouts-${s.player}`}>
                      {s.checkouts} <small>of {game.targets.length}</small>
                    </td>
                    <td>
                      {s.checkoutRate === null ? (
                        "–"
                      ) : (
                        <>
                          {Math.round(s.checkoutRate * 100)}% <small>{`${s.checkouts}/${s.checkoutAttempts}`}</small>
                        </>
                      )}
                    </td>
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
        <p className="tv-text" style={{ marginTop: "calc(var(--k-u) * 32)" }}>
          {game.kind === "checkout"
            ? `A rematch deals 10 new finishes${game.log.config.players.length > 1 ? `, and ${game.log.config.players[1]} throws first` : ""}.`
            : game.log.config.players.length > 1
              ? `In a rematch, ${game.log.config.players[1]} throws first.`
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
function useMatchHeat(gameId: string, game: GameState): HeatPoint[] | null {
  const [heat, setHeat] = useState<{ key: string; points: HeatPoint[] } | null>(null);
  // An undo after the match ended can lead to a different finish, so the key includes the final turn.
  const key = `${gameId}:${game.turnIndex}:${currentTurn(game).darts.length}`;
  const wanted = game.legsToWin > 1;
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    fetch(`/api/games/${encodeURIComponent(gameId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ stats: PlayerStats[] }>) : null))
      .then(
        (r) => r && !cancelled && setHeat({ key, points: r.stats.flatMap((s) => s.heat) }),
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [gameId, key, wanted]);
  return wanted && heat?.key === key ? heat.points : null;
}
