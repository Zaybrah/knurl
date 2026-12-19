import { playerStats, type GameState } from "@knurl/rules";
import { BoardSvg } from "./BoardSvg";

const COLORS = ["#ffd23f", "#3fa7ff", "#ff5fd2", "#7dff5f", "#ff8c3f", "#b28cff"];

/** End-of-game stats per player, with a heatmap of the darts that have board positions. */
export function GameStats({ game }: { game: GameState }) {
  const stats = playerStats(game);
  const x01 = game.kind === "x01";
  const heat = stats.flatMap((s) => s.heat.map((h) => ({ ...h, player: s.player })));
  return (
    <section className="stats" aria-label="Game stats">
      <table>
        <thead>
          <tr>
            <th>Player</th>
            <th>Darts</th>
            {x01 ? (
              <>
                <th>3-dart avg</th>
                <th>First 9</th>
                <th>Checkout</th>
                <th>Best turn</th>
              </>
            ) : (
              <>
                <th>Marks/round</th>
                <th>Points</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => (
            <tr key={s.player}>
              <th scope="row">
                <span style={{ color: COLORS[s.player] }}>●</span> {s.name}
              </th>
              <td>{s.darts}</td>
              {x01 ? (
                <>
                  <td data-testid={`avg-${s.player}`}>{s.threeDartAverage.toFixed(2)}</td>
                  <td>{s.firstNineAverage.toFixed(2)}</td>
                  <td data-testid={`checkout-${s.player}`}>
                    {s.checkoutRate === null
                      ? "–"
                      : `${Math.round(s.checkoutRate * 100)}% (${s.checkouts}/${s.checkoutAttempts})`}
                  </td>
                  <td>{s.highestTurn}</td>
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
      {heat.length > 0 && (
        <figure className="heatmap">
          <BoardSvg size="280px">
            {heat.map((h, i) => (
              <circle
                key={i}
                cx={h.x}
                cy={h.y}
                r={5}
                fill={COLORS[h.player]}
                stroke="#000"
                strokeWidth={1}
                opacity={0.85}
              />
            ))}
          </BoardSvg>
          <figcaption>Where the darts landed</figcaption>
        </figure>
      )}
    </section>
  );
}
