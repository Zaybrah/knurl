import { finishingOf, hasWinner, isComputer, type GameConfig, type PlayerStats } from "@knurl/rules";
import { Banner, Board, Button } from "@knurl/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "wouter";
import { gameLabel, oneDecimal } from "../format";
import { playersText, resultText, useJson, whenText, type GameDetail } from "../roomGames";
import { gamesPath, statsPath } from "../routes";
import { Stat } from "./Stats";

/** The id from the path, or null when it isn't valid percent-encoding (a hand-typed "%E0"). */
function decodeId(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** /r/:code/games/:id: one past game, with each player's stats and heatmap over the whole match. */
export function GameRecordScreen({ code, rawId }: { code: string; rawId: string }) {
  const id = decodeId(rawId);
  const { load, retry } = useJson<GameDetail>(
    id === null ? null : `/api/rooms/${encodeURIComponent(code)}/games/${encodeURIComponent(id)}`,
  );
  if (id === null || load.kind === "missing") return <GameNotFound code={code} />;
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

function GameNotFound({ code }: { code: string }) {
  return (
    <main className="phone">
      <Link href={gamesPath(code)} className="link-back">
        <ChevronLeft aria-hidden="true" /> Past games
      </Link>
      <h1 className="phone-title">Game not found</h1>
      <p className="muted">
        It isn't one of room {code}'s games. The link may be mistyped, or the game is from another room.
      </p>
      <Link href={gamesPath(code)} className="k-btn k-btn--primary k-btn--block">
        Past games in room {code}
      </Link>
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
        {gameLabel(game.config)} · {resultText(game)} · <span className="nowrap">{whenText(game.createdAt)}</span>
      </p>
      {game.stats.map((s) => (
        <section key={s.player} className="game-player" aria-label={s.name} data-testid={`game-player-${s.player}`}>
          <PlayerHead code={code} game={game} player={s.player} name={s.name} />
          <div className="stat-grid">
            {match && <Stat label="Legs" value={String(s.legsWon)} note={`first to ${game.config.legs}`} />}
            {x01 ? (
              <X01Stats s={s} />
            ) : game.kind === "cricket" ? (
              <CricketStats s={s} />
            ) : (
              <PracticeStats s={s} config={game.config} highest={game.highest?.[s.player] ?? null} />
            )}
          </div>
          {s.heat.length > 0 ? (
            <figure className="game-player__board">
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

/** The whole heading is the link to the player's stats: a full-width target. The computer has none. */
function PlayerHead({ code, game, player, name }: { code: string; game: GameDetail; player: number; name: string }) {
  const title = (
    <span>
      {name}
      {game.tie?.players.includes(player) ? (
        <span className="brass"> · tied</span>
      ) : (
        game.winner === player && hasWinner(game.config) && <span className="brass"> · winner</span>
      )}
    </span>
  );
  return (
    <h2 className="game-player__head">
      {isComputer(game.config, player) ? (
        <span className="game-player__link">{title}</span>
      ) : (
        <Link href={statsPath(code, name)} className="game-player__link">
          {title}
          <span className="game-player__more">
            All stats <ChevronRight aria-hidden="true" />
          </span>
        </Link>
      )}
    </h2>
  );
}

/** "1 × 180 · 2 × 100+", leaving out what didn't happen. */
function bigVisits(s: PlayerStats): string {
  const parts = [s.maxes > 0 && `${s.maxes} × 180`, s.tons - s.maxes > 0 && `${s.tons} × 100+`].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "points in one visit";
}

function X01Stats({ s }: { s: PlayerStats }) {
  return (
    <>
      <Stat label="3-dart average" value={oneDecimal(s.threeDartAverage)} note={`over ${s.darts} darts`} />
      <Stat label="First 9" value={oneDecimal(s.firstNineAverage)} note="average of the first three visits" />
      <Stat
        label="Checkout rate"
        value={s.checkoutRate === null ? "–" : `${Math.round(s.checkoutRate * 100)}%`}
        note={s.checkoutAttempts > 0 ? `${s.checkouts} of ${s.checkoutAttempts} tries` : "no darts at a finish"}
      />
      <Stat label="Best visit" value={String(s.highestTurn)} note={bigVisits(s)} />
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

function PracticeStats({ s, config, highest }: { s: PlayerStats; config: GameConfig; highest: number | null }) {
  const finishing = finishingOf(config);
  if (finishing) {
    return (
      <>
        {finishing.game === "121" && (
          <Stat label="Highest finish" value={highest === null ? "–" : String(highest)} note="started at 121" />
        )}
        <Stat label="Checkouts" value={`${s.checkouts} of ${finishing.total}`} note="finishes taken out" />
        <Stat
          label="At a finishing double"
          value={s.checkoutRate === null ? "–" : `${Math.round(s.checkoutRate * 100)}%`}
          note={`${s.checkouts} of ${s.checkoutAttempts} darts`}
        />
      </>
    );
  }
  const bobs27 = config.kind === "bobs27";
  if (config.kind === "practice" && config.game === "high-score")
    return <Stat label="Score" value={String(s.points)} note={`with ${s.darts} darts`} />;
  return (
    <>
      <Stat
        label="Hit rate"
        value={s.darts ? `${Math.round((s.marks / s.darts) * 100)}%` : "–"}
        note={`${s.marks} of ${s.darts} darts on target`}
      />
      {bobs27 ? (
        <>
          <Stat label="Score" value={String(s.points)} note="started on 27" />
          <Stat
            label="Best round"
            value={s.highestTurn > 0 ? `+${s.highestTurn}` : String(s.highestTurn)}
            note="in one visit"
          />
        </>
      ) : config.kind === "practice" ? (
        config.game !== "doubles" && <Stat label="Score" value={String(s.points)} note="at the end" />
      ) : (
        <Stat
          label="Darts per target"
          value={s.marks ? (s.darts / s.marks).toFixed(1) : "–"}
          note={`${s.marks} targets hit`}
        />
      )}
    </>
  );
}
