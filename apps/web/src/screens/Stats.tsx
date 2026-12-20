import { playerId } from "@knurl/protocol";
import { Banner, Board, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { oneDecimal } from "../format";

interface Summary {
  name: string;
  games: number;
  wins: number;
  x01: {
    games: number;
    darts: number;
    threeDartAverage: number;
    highestTurn: number;
    maxes: number;
    checkoutAttempts: number;
    checkouts: number;
    checkoutRate: number | null;
  };
  cricket: { games: number; darts: number; marksPerRound: number };
  heat: { x: number; y: number }[];
}

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; data: Summary };

/** One player's stats in a room. */
export function Stats({ code, name }: { code: string; name: string }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/rooms/${encodeURIComponent(code)}/stats/${playerId(name)}`)
      .then(async (res) => {
        if (!res.ok)
          throw new Error(
            res.status === 404 ? `There's no room ${code}.` : `The server could not load stats (${res.status}).`,
          );
        return (await res.json()) as Summary;
      })
      .then(
        (data) => !cancelled && setLoad({ kind: "done", data }),
        (e: unknown) =>
          !cancelled &&
          setLoad({
            kind: "error",
            message:
              e instanceof TypeError ? "Cannot reach the Knurl server." : e instanceof Error ? e.message : String(e),
          }),
      );
    return () => {
      cancelled = true;
    };
  }, [code, name, attempt]);

  return (
    <main className="phone" aria-busy={load.kind === "loading"}>
      <Link href={`/r/${code}/scoreboard`} className="link-back">
        <ChevronLeft aria-hidden="true" /> Room {code}
      </Link>
      <h1 className="phone-title">{name}</h1>
      {load.kind === "loading" && (
        <div className="stat-grid" data-testid="stats-loading" aria-label="Loading stats">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="k-skeleton" style={{ height: 72 }} />
          ))}
        </div>
      )}
      {load.kind === "error" && (
        <>
          <Banner tone="bad">{load.message}</Banner>
          <Button
            onClick={() => {
              setLoad({ kind: "loading" });
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </>
      )}
      {load.kind === "done" && load.data.games === 0 && (
        <section className="stack" data-testid="stats-empty">
          <h2 className="remote-name">No stats yet</h2>
          <p className="muted">Stats appear here after {name} has thrown darts in a game in this room.</p>
          <Link href={`/r/${code}/remote`} className="k-btn k-btn--primary k-btn--block">
            Start a game
          </Link>
        </section>
      )}
      {load.kind === "done" && load.data.games > 0 && <Filled data={load.data} />}
    </main>
  );
}

function Filled({ data }: { data: Summary }) {
  const x = data.x01;
  return (
    <>
      <p className="muted">
        {data.games} {data.games === 1 ? "game" : "games"}, {data.wins} won
      </p>
      <div className="stat-grid">
        {x.games > 0 && (
          <>
            <Stat label="3-dart average" value={oneDecimal(x.threeDartAverage)} note={`over ${x.darts} darts`} />
            <Stat
              label="Checkout rate"
              value={x.checkoutRate === null ? "–" : `${Math.round(x.checkoutRate * 100)}%`}
              note={`${x.checkouts} of ${x.checkoutAttempts} tries`}
            />
            <Stat label="Best visit" value={String(x.highestTurn)} note="points in one visit" />
            <Stat label="180s" value={String(x.maxes)} note={`in ${x.games} X01 ${x.games === 1 ? "game" : "games"}`} />
          </>
        )}
        {data.cricket.games > 0 && (
          <Stat
            label="Marks per round"
            value={data.cricket.marksPerRound.toFixed(2)}
            note={`over ${data.cricket.darts} darts`}
          />
        )}
      </div>
      <figure className="stats-board" style={{ margin: 0 }}>
        <Board quiet heat={data.heat} label={`Heatmap of ${data.heat.length} darts`} />
        <figcaption className="label">
          {data.heat.length > 0 ? "Where the darts landed" : "No board positions recorded yet"}
        </figcaption>
      </figure>
    </>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div>
      <span className="k-stat__label">{label}</span>
      <span className="k-stat__value">{value}</span>
      <span className="k-stat__note">{note}</span>
    </div>
  );
}
