import { turnDarts, type GameState } from "@knurl/rules";
import { Button, Legs } from "@knurl/ui";
import { CHECK_DARTS, currentTurn, oneDecimal } from "../format";
import type { RoomConnection } from "../useRoom";

/** Between legs: who won, how, the standings, and who throws first next. `onPhone`: the camera phone has a button for it. */
export function LegWon({
  game,
  check,
  onPhone,
  onNext,
  boards,
}: {
  game: GameState;
  check: boolean;
  onPhone: boolean;
  onNext: () => void;
  /** In a match between two homes: where the next one throws. */
  boards?: RoomConnection["boards"];
}) {
  const players = game.log.config.players;
  const winner = game.legWinner!;
  const legTurns = game.turns.filter((t) => t.leg === game.leg);
  const winnerTurns = legTurns.filter((t) => t.player === winner);
  const darts = winnerTurns.reduce((a, t) => a + turnDarts(t), 0);
  const scored = winnerTurns.reduce((a, t) => a + t.scored, 0);
  const last = currentTurn(game);
  const nextStarter = (game.leg + 1) % players.length;
  const where = boards?.find((b) => b.board === game.log.config.boards?.[nextStarter]);
  return (
    // With the legs of more players the button falls off a small TV.
    <div className={`tv-won tv-won--list${players.length > 3 ? " is-full" : ""}`}>
      <section aria-label={`Leg ${game.leg + 1} won`}>
        <span className="tv-state">
          Leg {game.leg + 1} won{check && ` · ${CHECK_DARTS}`}
        </span>
        <h1 data-testid="leg-winner">
          {players[winner]} wins leg {game.leg + 1}
        </h1>
        <div className="row tv-facts" style={{ gap: "calc(var(--k-u) * 96)", alignItems: "flex-start" }}>
          {game.kind === "x01" && (
            <span>
              <span className="k-stat__label">Checkout</span>
              <span className="k-stat__value brass">{last.scored}</span>
              <span className="k-stat__note">
                {last.entered
                  ? `Entered · ${last.entered.darts === 1 ? "1 dart" : `${last.entered.darts} darts`}`
                  : last.darts.map((d) => d.segment).join(" ")}
              </span>
            </span>
          )}
          <span>
            <span className="k-stat__label">Darts</span>
            <span className="k-stat__value">{darts}</span>
          </span>
          {game.kind === "x01" && (
            <span>
              <span className="k-stat__label">Leg average</span>
              <span className="k-stat__value">{darts ? oneDecimal((scored / darts) * 3) : "–"}</span>
            </span>
          )}
        </div>
        <div className="tv-devices" aria-label={`Legs, first to ${game.legsToWin}`}>
          <span className="tv-label">First to {game.legsToWin}</span>
          <div className={`tv-standings${players.length > 2 ? " is-columns" : ""}`}>
            {players.map((name, i) => (
              <span key={i} className="tv-standing" data-testid={`standing-${i}`}>
                <b>{name}</b>
                <Legs won={game.legsWon[i]!} of={game.legsToWin} />
              </span>
            ))}
          </div>
        </div>
        <div className="row" style={{ marginTop: "calc(var(--k-u) * 40)" }}>
          <p className="tv-text">
            Leg {game.leg + 2}: <b>{players[nextStarter]}</b> throws first{where && `, at ${where.name}`}.
          </p>
          <Button variant="primary" className="tv-btn" onClick={onNext}>
            Start next leg
          </Button>
          {onPhone && <p className="tv-text">Or press Next leg on the phone.</p>}
        </div>
      </section>
    </div>
  );
}
