import type { PlayerStats } from "@knurl/rules";
import { Banner, Board, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { Link } from "wouter";
import { NotFound } from "../components/NotFound";
import { gameLabel, oneDecimal } from "../format";
import { playersText, resultText, useJson, whenText, type GameDetail } from "../roomGames";
import { gamesPath, statsPath } from "../routes";
import { Stat } from "./Stats";

/** /r/:code/games/:id: one past game, with each player's stats and heatmap over the whole match. */
export function GameRecordScreen({ code, id }: { code: string; id: string }) {
  const { load, retry } = useJson<GameDetail>(`/api/rooms/${encodeURIComponent(code)}/games/${encodeURIComponent(id)}`);
  if (load.kind === "missing")
    return <NotFound title="Game not found" back={{ href: gamesPath(code), label: "Past games" }} />;
  return (
    <main className="phone" aria-busy={load.kind === "loading"}>
      <Link href={gamesPath(code)} className="link-back">
        <ChevronLeft aria-hidden="true" /> Past games
      </Link>
      {load.kind === "loading" && (
        <div className="stat-grid" aria-label="Loading the game">
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className="k-skeleton" style={{ height: 72 }} />
          ))}
        </div>
      )}
      {load.kind === "error" && (
        <>
          <Banner tone="bad">{load.message}</Banner>
          <Button onClick={retry}>Try again</Button>
        </>
      )}
      {load.kind === "done" && <Filled code={code} game={load.data} />}
    </main>
  );
}

function Filled({ code, game }: { code: string; game: GameDetail }) {
  const x01 = game.kind === "x01";
  const match = (game.config.legs ?? 1) > 1;
  return (
    <>
      <h1 className="phone-title">{playersText(game.players)}</h1>
      <p className="muted" data-testid="game-meta">
        {gameLabel(game.config)} · {resultText(game)} · {whenText(game.createdAt)}
      </p>
      {game.stats.map((s) => (
        <section key={s.player} className="stack" aria-label={s.name} data-testid={`game-player-${s.player}`}>
          <h2 className="remote-name">
            <Link href={statsPath(code, s.name)}>{s.name}</Link>
            {game.winner === s.player && <span className="brass"> · winner</span>}
          </h2>
          <div className="stat-grid">
            {match && <Stat label="Legs" value={String(s.legsWon)} note={`first to ${game.config.legs}`} />}
            {x01 ? <X01Stats s={s} /> : <CricketStats s={s} />}
          </div>
          {s.heat.length > 0 ? (
            <figure className="stats-board" style={{ margin: 0 }}>
              <Board quiet heat={s.heat} label={`Heatmap of ${s.heat.length} darts by ${s.name}`} />
              <figcaption className="label">Where {s.name}'s darts landed</figcaption>
            </figure>
          ) : (
            <p className="label">No board positions recorded for {s.name}</p>
          )}
        </section>
      ))}
    </>
  );
}

function X01Stats({ s }: { s: PlayerStats }) {
  return (
    <>
      <Stat label="3-dart average" value={oneDecimal(s.threeDartAverage)} note={`over ${s.darts} darts`} />
      <Stat label="First 9" value={oneDecimal(s.firstNineAverage)} note="average of the first three visits" />
      <Stat
        label="Checkout rate"
        value={s.checkoutRate === null ? "–" : `${Math.round(s.checkoutRate * 100)}%`}
        note={`${s.checkouts} of ${s.checkoutAttempts} tries`}
      />
      <Stat label="Best visit" value={String(s.highestTurn)} note={`${s.maxes} × 180, ${s.tons} × 100+`} />
    </>
  );
}

function CricketStats({ s }: { s: PlayerStats }) {
  return (
    <>
      <Stat label="Marks per round" value={s.marksPerRound.toFixed(2)} note={`over ${s.darts} darts`} />
      <Stat label="Points" value={String(s.points)} note="in the last leg" />
      <Stat label="Best round" value={String(s.highestTurn)} note="marks in one visit" />
    </>
  );
}
