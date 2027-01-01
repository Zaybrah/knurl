import { playerId } from "@knurl/protocol";
import { DOUBLES, type DoubleRecord, type Segment } from "@knurl/rules";
import { Banner, Board, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "wouter";
import { oneDecimal } from "../format";
import {
  barGeometry,
  doubleName,
  MIN_DOUBLE_DARTS,
  doublesExtremes,
  progressSeries,
  type HistoryEntry,
  type ProgressSeries,
} from "../progress";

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
  doubles: Partial<Record<Segment, DoubleRecord>>;
  history: HistoryEntry[];
}

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; data: Summary };

/** Games against the computer aren't in `games`, but their darts are in the rest. */
export const hasStats = (s: { games: number; x01: { games: number } | null }) => s.games > 0 || (s.x01?.games ?? 0) > 0;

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
      {load.kind === "done" && !hasStats(load.data) && (
        <section className="stack" data-testid="stats-empty">
          <h2 className="remote-name">No stats yet</h2>
          <p className="muted">Stats appear here after {name} has thrown darts in a game in this room.</p>
          <Link href={`/r/${code}/remote`} className="k-btn k-btn--primary k-btn--block">
            Start a game
          </Link>
        </section>
      )}
      {load.kind === "done" && hasStats(load.data) && <Filled data={load.data} />}
    </main>
  );
}

function Filled({ data }: { data: Summary }) {
  const x = data.x01;
  return (
    <>
      {data.games > 0 && (
        <p className="muted">
          {data.games} {data.games === 1 ? "game" : "games"}, {data.wins} won
        </p>
      )}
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
      <Progress history={data.history} />
      <Doubles doubles={data.doubles} />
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

/** One small bar chart per kind of game, oldest on the left. */
function Progress({ history }: { history: HistoryEntry[] }) {
  const series = progressSeries(history);
  // Nothing to chart until some kind of game has two results.
  if (series.length === 0) return null;
  const charted = new Set(series.map((s) => s.kind));
  // A kind with a single result has no chart yet: say so, rather than leave it out silently.
  const waiting = history.some((h) => !charted.has(h.kind));
  return (
    <section className="stack" aria-labelledby="progress-title">
      <h2 id="progress-title" className="remote-name">
        Progress
      </h2>
      {series.map((s) => (
        <ProgressChart key={s.kind} series={s} />
      ))}
      {waiting && (
        <p className="muted" data-testid="progress-hint">
          A chart appears once there are two games of a kind.
        </p>
      )}
    </section>
  );
}

function ProgressChart({ series }: { series: ProgressSeries }) {
  const { points, format } = series;
  const { zero, bars } = barGeometry(points.map((p) => p.value));
  const first = points[0]!;
  const last = points.at(-1)!;
  return (
    <figure className="progress" data-testid={`progress-${series.kind}`}>
      <figcaption className="spread">
        <span>
          <span className="k-stat__label">{series.title}</span>{" "}
          <span className="muted">{series.by === "day" ? "by day" : "per game"}</span>
        </span>
        <span>
          Latest <b data-testid={`progress-${series.kind}-latest`}>{format(last.value)}</b>, from {format(first.value)}
        </span>
      </figcaption>
      <ol className="progress__bars" style={{ "--zero": `${zero}%` } as CSSProperties}>
        {points.map((p, i) => (
          <li key={i} className={i === points.length - 1 ? "is-latest" : undefined}>
            <span
              className={`progress__bar${p.value === 0 ? " is-zero" : ""}`}
              style={{ top: `${bars[i]!.top}%`, height: `${bars[i]!.height}%` }}
              data-testid={`progress-${series.kind}-bar`}
            />
            <span className="k-sr">
              {series.by === "day" ? p.label : `Game ${p.label}`}: {format(p.value)}
            </span>
          </li>
        ))}
      </ol>
      {/* Each bar's value under it: at most 10 bars, so they fit. */}
      <ol className="progress__values" aria-hidden="true" data-testid={`progress-${series.kind}-values`}>
        {points.map((p, i) => (
          <li key={i} className={i === points.length - 1 ? "is-latest" : undefined}>
            {format(p.value)}
          </li>
        ))}
      </ol>
      <div className="progress__axis spread" aria-hidden="true">
        <span>{series.by === "day" ? first.label : "Game 1"}</span>
        <span>{series.by === "day" ? last.label : `Game ${last.label}`}</span>
      </div>
      {series.note && (
        <p className="muted progress__note" data-testid={`progress-${series.kind}-note`}>
          {series.note}
        </p>
      )}
    </figure>
  );
}

/** Hit rate at each double, where the target was known. */
function Doubles({ doubles }: { doubles: Partial<Record<Segment, DoubleRecord>> }) {
  const darts = DOUBLES.reduce((n, d) => n + (doubles[d]?.attempts ?? 0), 0);
  if (darts === 0) return null;
  const extremes = doublesExtremes(doubles);
  const rate = (d: Segment) => `${Math.round((doubles[d]!.hits / doubles[d]!.attempts) * 100)}%`;
  const said = (d: Segment) => `${doubleName(d)}, ${rate(d)} (${doubles[d]!.hits} of ${doubles[d]!.attempts})`;
  return (
    <section className="stack" aria-labelledby="doubles-title" data-testid="doubles">
      <h2 id="doubles-title" className="remote-name">
        Doubles
      </h2>
      <p className="muted">
        {darts} {darts === 1 ? "dart" : "darts"} at a double: on finishes in X01, Checkouts and 121, and in Weakest
        doubles, Bob's 27, and Around the Clock on Doubles. A double is shaded by its hit rate once it has{" "}
        {MIN_DOUBLE_DARTS} darts.
      </p>
      {extremes && (
        <p data-testid="doubles-extremes">
          Of the doubles with {MIN_DOUBLE_DARTS} or more darts: best {said(extremes.best)}; needs work{" "}
          {said(extremes.weakest)}.
        </p>
      )}
      <ul className="doubles-grid">
        {DOUBLES.map((d) => {
          const r = doubles[d];
          const rated = r !== undefined && r.attempts >= MIN_DOUBLE_DARTS;
          const cls = !r
            ? "is-empty"
            : d === extremes?.best
              ? "is-rated is-best"
              : d === extremes?.weakest
                ? "is-rated is-weak"
                : rated
                  ? "is-rated"
                  : "is-few";
          return (
            <li
              key={d}
              className={cls}
              data-testid={`double-${d}`}
              style={rated ? ({ "--rate": r.hits / r.attempts } as CSSProperties) : undefined}
            >
              <span className="doubles-grid__name">{doubleName(d)}</span>
              <b>{r ? rate(d) : "–"}</b>
              <span className="doubles-grid__count">
                {r ? `${r.hits}/${r.attempts}` : <span className="k-sr">no darts</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
