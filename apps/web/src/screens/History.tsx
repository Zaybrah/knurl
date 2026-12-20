import { Banner, Button } from "@knurl/ui";
import { ChevronLeft, ChevronRight, CircleSlash, Play, Trophy } from "lucide-react";
import { Link } from "wouter";
import { gameLabel } from "../format";
import { playersText, resultText, roomGamesUrl, useJson, whenText, type GameItem } from "../roomGames";
import { gamePath } from "../routes";

/** /r/:code/games: the games played in a room, newest first. */
export function History({ code }: { code: string }) {
  const { load, retry } = useJson<{ games: GameItem[] }>(roomGamesUrl(code));
  // A game started and abandoned before a dart was thrown isn't worth a row.
  const games = load.kind === "done" ? load.data.games.filter((g) => !(g.status === "abandoned" && g.darts === 0)) : [];
  return (
    <main className="phone" aria-busy={load.kind === "loading"}>
      <Link href={`/r/${code}`} className="link-back">
        <ChevronLeft aria-hidden="true" /> Room {code}
      </Link>
      <h1 className="phone-title">Past games</h1>
      {load.kind === "loading" && (
        <div className="stack" data-testid="history-loading" aria-label="Loading past games">
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className="k-skeleton" style={{ height: 64 }} />
          ))}
        </div>
      )}
      {load.kind === "missing" && <Banner tone="bad">There's no room {code}.</Banner>}
      {load.kind === "error" && (
        <>
          <Banner tone="bad">{load.message}</Banner>
          <Button onClick={retry}>Try again</Button>
        </>
      )}
      {load.kind === "done" && games.length === 0 && (
        <section className="stack" data-testid="history-empty">
          <p className="muted">No games in this room yet. They show up here once a game has started.</p>
          <Link href={`/r/${code}/remote`} className="k-btn k-btn--primary k-btn--block">
            Start a game
          </Link>
        </section>
      )}
      {games.length > 0 && (
        <nav className="stack" aria-label="Past games">
          {games.map((g) => (
            <Link key={g.id} href={gamePath(code, g.id)} className="k-row" data-testid="history-game">
              <span className="k-row__icon">
                {g.status === "finished" ? (
                  <Trophy aria-hidden="true" />
                ) : g.status === "active" ? (
                  <Play aria-hidden="true" />
                ) : (
                  <CircleSlash aria-hidden="true" />
                )}
              </span>
              <span>
                <span className="k-row__title">{playersText(g.players)}</span>
                <span className="k-row__meta">
                  {gameLabel(g.config)} · {resultText(g)} · <span className="nowrap">{whenText(g.createdAt)}</span>
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="muted" />
            </Link>
          ))}
        </nav>
      )}
    </main>
  );
}
