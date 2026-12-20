import { playerStats, type GameState } from "@knurl/rules";
import { Board } from "@knurl/ui";
import { Link } from "wouter";
import { oneDecimal } from "../format";
import { statsPath } from "../routes";

/** End-of-game results: one row per player, with the basis of every rate shown. */
export function MatchSummary({ game, code }: { game: GameState; code: string }) {
  const stats = playerStats(game);
  const x01 = game.kind === "x01";
  const heat = stats.flatMap((s) => s.heat);
  const match = game.legsToWin > 1;
  const won = game.legsWon[game.winner!]!;
  const best = Math.max(0, ...game.legsWon.filter((_, i) => i !== game.winner));
  return (
    <div className="tv-won">
      <section aria-label="Result">
        <span className="tv-state">{match ? "Match over" : "Game over"}</span>
        <h1 data-testid="winner">
          {game.log.config.players[game.winner!]} wins{match ? `, ${won} ${won === 1 ? "leg" : "legs"} to ${best}` : ""}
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
              ) : (
                <>
                  <th>Marks per round</th>
                  <th>Points</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {stats.map((s) => (
              <tr key={s.player} className={s.player === game.winner ? "is-winner" : undefined}>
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
                ) : (
                  <>
                    <td>{s.marksPerRound.toFixed(2)}</td>
                    <td>{s.points}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="tv-text" style={{ marginTop: "calc(var(--k-u) * 32)" }}>
          Start a rematch or a new game from a remote.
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
