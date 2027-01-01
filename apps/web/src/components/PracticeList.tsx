import { playerStats } from "@knurl/rules";
import { Check, X } from "lucide-react";
import { Link } from "wouter";
import { listHeads, listRows, listScore, type ListedState } from "../practiceList";
import { statsPath } from "../routes";

const HEADS = {
  checkouts: { score: "Checkouts", cells: "Finishes" },
  "121": { score: "Highest", cells: "Numbers" },
  doubles: { score: "Hits", cells: "Doubles" },
  scoring: { score: "Score", cells: "" },
};

/** On a TV at the end of a practice game: everything that each player made and missed. `top`: who was best. */
export function PracticeList({
  game,
  code,
  top,
}: {
  game: ListedState;
  code: string;
  top: readonly (number | null)[];
}) {
  const heads = HEADS[game.kind === "checkout" ? game.game : game.kind];
  const columnHeads = listHeads(game);
  const rows = listRows(game);
  const columns = Math.max(...rows.map((cells) => cells.length));
  const hasRate = game.kind === "checkout";
  return (
    <table className="tv-table tv-list-table" aria-label="Game stats">
      <colgroup>
        <col />
        <col className="tv-list-table__score" />
        {Array.from({ length: columns }, (_, i) => (
          <col key={i} className="tv-list-table__cell" />
        ))}
        {hasRate && <col className="tv-list-table__rate" />}
      </colgroup>
      <thead>
        <tr>
          <th>Player</th>
          <th>{heads.score}</th>
          {columnHeads ? (
            columnHeads.map(({ name, said }, i) => (
              <th key={i} className="tv-list-cell" aria-label={said}>
                {name}
              </th>
            ))
          ) : (
            <th colSpan={columns}>{heads.cells}</th>
          )}
          {hasRate && <th>At a double</th>}
        </tr>
      </thead>
      <tbody>
        {playerStats(game).map(({ player, name, checkoutRate }) => {
          const { value, of } = listScore(game, player);
          const cells = rows[player]!;
          return (
            <tr key={player} className={top.includes(player) ? "is-winner" : undefined}>
              <td>
                <Link href={statsPath(code, name)}>{name}</Link>
              </td>
              <td data-testid={`list-score-${player}`}>
                {value}
                {of && <small> {of}</small>}
              </td>
              {cells.map((c, i) => (
                <td key={i} className={`tv-list-cell${c.isMade ? " is-made" : ""}`} data-testid={`list-${player}-${i}`}>
                  <span className="k-sr">{c.said}</span>
                  <span aria-hidden="true">{c.name}</span>
                  {(c.mark || c.text) && (
                    <span aria-hidden="true" className="tv-list-cell__mark">
                      {c.mark === "check" ? <Check /> : c.mark === "cross" ? <X /> : null}
                      {c.text}
                    </span>
                  )}
                </td>
              ))}
              {cells.length < columns && <td colSpan={columns - cells.length} />}
              {hasRate && <td>{checkoutRate === null ? "–" : `${Math.round(checkoutRate * 100)}%`}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
