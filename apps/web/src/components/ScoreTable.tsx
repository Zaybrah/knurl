import { CRICKET_TARGETS, type GameState } from "@knurl/rules";

const markSymbol = (m: number) => ["", "/", "X", "Ⓧ"][m] ?? "";

/** Scores for every player; the current player is highlighted. */
export function ScoreTable({ game }: { game: GameState }) {
  const players = game.log.config.players;
  if (game.kind === "x01") {
    return (
      <table className="scores">
        <tbody>
          {players.map((name, i) => (
            <tr key={i} className={i === game.currentPlayer && !game.finished ? "current" : undefined}>
              <th scope="row">{name}</th>
              <td className="big" data-testid={`score-${i}`}>
                {game.remaining[i]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <table className="scores cricket">
      <thead>
        <tr>
          <th />
          {CRICKET_TARGETS.map((t) => (
            <th key={t}>{t === 25 ? "Bull" : t}</th>
          ))}
          <th>Points</th>
        </tr>
      </thead>
      <tbody>
        {players.map((name, i) => (
          <tr key={i} className={i === game.currentPlayer && !game.finished ? "current" : undefined}>
            <th scope="row">{name}</th>
            {game.marks[i]!.map((m, k) => (
              <td key={k} data-testid={`marks-${i}-${CRICKET_TARGETS[k]}`}>
                {markSymbol(m)}
              </td>
            ))}
            <td className="big" data-testid={`score-${i}`}>
              {game.points[i]}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
