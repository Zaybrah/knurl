import type { GameCommandInput } from "@knurl/protocol";
import { MAX_LEGS, type GameConfig } from "@knurl/rules";
import { Button } from "@knurl/ui";
import { Minus, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { CHECKOUT_RANGE_LABELS } from "../format";
import { recentPlayers, roomGamesUrl, useJson, type GameItem } from "../roomGames";
import {
  averageFrom,
  computerIn,
  isPerson,
  nextAverage,
  playersOf,
  rowsFrom,
  withComputer,
  withPlayer,
  withRecent,
  type Row,
} from "../setupPlayers";
import { Seg } from "./Seg";

type Play = "match" | "practice";
type Game = number | "cricket";
type Drill = "clock" | "bobs27" | "checkout";
type Range = "low" | "mid" | "high";

/** A new seed for checkout practice's finishes. */
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

/** The new-game form: match or practice, game or drill, rules, players in throwing order. */
/** `disabled` while the room connection is not open, so a tap on Start is never lost. */
export function GameSetup({
  previous,
  onStart,
  onCancel,
  disabled = false,
  code,
  aside,
  primary = true,
}: {
  previous?: GameConfig | undefined;
  onStart: (c: GameCommandInput) => void;
  /** Shown as a Cancel button when given. */
  onCancel?: () => void;
  disabled?: boolean;
  /** The room, to offer its recent players as one-tap choices. */
  code?: string;
  /** Shown under the players (the TV puts the room's QR code there, so phones can still join). */
  aside?: ReactNode;
  /** false when the screen already has its main action (Rematch): Start game is then a plain button. */
  primary?: boolean;
}) {
  const [play, setPlay] = useState<Play>(
    previous?.kind === "clock" || previous?.kind === "bobs27" || previous?.kind === "checkout" ? "practice" : "match",
  );
  const [game, setGame] = useState<Game>(
    previous?.kind === "cricket" ? "cricket" : previous?.kind === "x01" ? previous.startScore : 501,
  );
  const [drill, setDrill] = useState<Drill>(
    previous?.kind === "bobs27" || previous?.kind === "checkout" ? previous.kind : "clock",
  );
  const [range, setRange] = useState<Range>(previous?.kind === "checkout" ? previous.range : "low");
  const [clockMode, setClockMode] = useState(previous?.kind === "clock" ? previous.mode : "any");
  const singleLeg = play === "practice" && drill !== "clock";
  const [outMode, setOutMode] = useState(previous?.kind === "x01" ? previous.outMode : "double");
  const [inMode, setInMode] = useState(previous?.kind === "x01" ? previous.inMode : "straight");
  const [mode, setMode] = useState(previous?.kind === "cricket" ? previous.mode : "standard");
  const [legs, setLegs] = useState(previous?.legs ?? 1);
  const [rows, setRows] = useState<Row[]>(() => rowsFrom(previous));
  // Kept while the computer is out of the game, for when it comes back.
  const [average, setAverage] = useState(() => averageFrom(previous));
  const isMatch = play === "match";
  const people = rows.filter(isPerson);

  const { load } = useJson<{ games: GameItem[] }>(code ? roomGamesUrl(code) : null);
  const key = (n: string) => n.trim().toLocaleLowerCase("en");
  const taken = new Set(people.map((p) => key(p.name)));
  const offered = load.kind === "done" ? recentPlayers(load.data.games).filter((n) => !taken.has(key(n))) : [];
  const canAddRecent = withRecent(rows, "") !== null;
  const morePlayers = withPlayer(rows);
  const withIt = isMatch ? withComputer(rows, average) : null;
  const remove = (row: Row) => setRows(rows.filter((r) => r !== row));
  const setLevel = (row: Row, next: number) => {
    setAverage(next);
    setRows(rows.map((r) => (r === row ? { average: next } : r)));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    const who = playersOf(rows, isMatch);
    if (!who) return;
    const names = who.players;
    onStart({
      type: "game.start",
      config:
        play === "practice"
          ? drill === "bobs27"
            ? { kind: "bobs27", players: names, legs: 1 }
            : drill === "checkout"
              ? { kind: "checkout", players: names, range, rounds: 10, seed: newSeed(), legs: 1 }
              : { kind: "clock", players: names, mode: clockMode, legs }
          : game === "cricket"
            ? { kind: "cricket", ...who, mode, legs }
            : { kind: "x01", ...who, startScore: game, outMode, inMode, legs },
    });
  };

  return (
    // Three parts: one column on a phone (the parts add no boxes there); the TV lays them out side by side.
    <form className="stack-lg setup-form" onSubmit={submit} aria-label="New game">
      <div className="setup-part setup-settings">
        <h1 className="phone-title">New game</h1>
        {/* Side by side on a TV, so the settings column is no taller than before Practice was added. */}
        <div className="setup-pair">
          <Seg<Play>
            label="Play"
            value={play}
            onChange={setPlay}
            options={[
              { value: "match", label: "Match" },
              { value: "practice", label: "Practice" },
            ]}
          />
          {play === "match" && (
            <Seg<Game>
              label="Game"
              value={game}
              onChange={setGame}
              options={[
                ...[501, 301, 701].map((s) => ({ value: s, label: String(s) })),
                // A rematch keeps an unusual start score (101, 901, …) instead of quietly changing it.
                ...(previous?.kind === "x01" && ![301, 501, 701].includes(previous.startScore)
                  ? [{ value: previous.startScore as Game, label: String(previous.startScore) }]
                  : []),
                { value: "cricket", label: "Cricket" },
              ]}
            />
          )}
        </div>
        {play === "practice" ? (
          <>
            <Seg<Drill>
              label="Drill"
              value={drill}
              onChange={setDrill}
              options={[
                { value: "clock", label: "Around the clock" },
                { value: "bobs27", label: "Bob's 27" },
                { value: "checkout", label: "Checkouts" },
              ]}
            />
            {drill === "clock" ? (
              <Seg
                label="Hits"
                value={clockMode}
                onChange={setClockMode}
                options={[
                  { value: "any", label: "Any" },
                  { value: "doubles", label: "Doubles" },
                  { value: "trebles", label: "Trebles" },
                ]}
              />
            ) : drill === "checkout" ? (
              <>
                <Seg<Range>
                  label="Finishes"
                  value={range}
                  onChange={setRange}
                  options={(["low", "mid", "high"] as const).map((r) => ({
                    value: r,
                    label: CHECKOUT_RANGE_LABELS[r],
                  }))}
                />
                <p className="muted">
                  10 random finishes, the same for everyone, one visit each. Finish on a double, as in 501.
                </p>
              </>
            ) : (
              <p className="muted">
                21 rounds at D1 to D20, then the bull, starting on 27. A hit adds the double; a round without one takes
                it off. Out at 0.
              </p>
            )}
          </>
        ) : game === "cricket" ? (
          <Seg
            label="Rules"
            value={mode}
            onChange={setMode}
            options={[
              { value: "standard", label: "Standard" },
              { value: "cutthroat", label: "Cut-throat" },
            ]}
          />
        ) : (
          <>
            <Seg
              label="Finish"
              value={outMode}
              onChange={setOutMode}
              options={[
                { value: "double", label: "Double out" },
                { value: "master", label: "Master out" },
                { value: "straight", label: "Straight out" },
              ]}
            />
            <Seg
              label="Start"
              value={inMode}
              onChange={setInMode}
              options={[
                { value: "straight", label: "Straight in" },
                { value: "double", label: "Double in" },
              ]}
            />
          </>
        )}
        {/* Bob's 27 is always one leg. */}
        {!singleLeg && (
          <div className="stack" style={{ gap: "var(--k-space-2)" }}>
            <span className="label" id="legs-label">
              Legs
            </span>
            <div
              className="player-row"
              style={{ gridTemplateColumns: "1fr auto auto", paddingBlock: "var(--k-space-1)" }}
            >
              <span aria-labelledby="legs-label" aria-live="polite" data-testid="legs-value">
                {legs === 1 ? "Single leg" : `First to ${legs}`}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Fewer legs"
                disabled={legs <= 1}
                onClick={() => setLegs(legs - 1)}
              >
                <Minus aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="More legs"
                disabled={legs >= MAX_LEGS}
                onClick={() => setLegs(legs + 1)}
              >
                <Plus aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="setup-part setup-players">
        <div className="stack" style={{ gap: "var(--k-space-2)" }}>
          <span className="label">Players, in throwing order</span>
          {offered.length > 0 && (
            <div className="chips" role="group" aria-label="Recent players">
              {offered.map((n) => (
                <button
                  key={n}
                  type="button"
                  className="chip"
                  disabled={!canAddRecent}
                  onClick={() => setRows(withRecent(rows, n) ?? rows)}
                >
                  <Plus aria-hidden="true" /> {n}
                </button>
              ))}
            </div>
          )}
          <div className="players">
            {(isMatch ? rows : people).map((row, i) =>
              isPerson(row) ? (
                <div key={i} className="player-row">
                  <span className="muted">{i + 1}</span>
                  <input
                    className="input"
                    aria-label={`Player ${i + 1} name`}
                    value={row.name}
                    maxLength={24}
                    onChange={(e) => setRows(rows.map((r) => (r === row ? { name: e.target.value } : r)))}
                  />
                  {people.length > 1 ? (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove player ${i + 1}`}
                      onClick={() => remove(row)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              ) : (
                <ComputerRow
                  key={i}
                  place={i + 1}
                  average={row.average}
                  inCricket={game === "cricket"}
                  onAverage={(next) => setLevel(row, next)}
                  onRemove={() => remove(row)}
                />
              ),
            )}
            {!isMatch && computerIn(rows) && <p className="muted">The computer doesn&apos;t play practice games.</p>}
            {(morePlayers || withIt) && (
              <div className="setup-add">
                {morePlayers && (
                  <Button variant="ghost" block onClick={() => setRows(morePlayers)}>
                    <Plus aria-hidden="true" /> Add player
                  </Button>
                )}
                {withIt && (
                  <Button variant="ghost" block onClick={() => setRows(withIt)}>
                    <Plus aria-hidden="true" /> Add the computer
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        {aside}
      </div>
      <div className="setup-part setup-actions">
        <Button type="submit" variant={primary ? "primary" : "secondary"} size="lg" block disabled={disabled}>
          {disabled ? (
            <>
              <span className="k-spinner" aria-hidden="true" /> Connecting…
            </>
          ) : (
            "Start game"
          )}
        </Button>
        {onCancel && (
          <Button variant="ghost" size="lg" block onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function ComputerRow({
  place,
  average,
  inCricket,
  onAverage,
  onRemove,
}: {
  place: number;
  average: number;
  inCricket: boolean;
  onAverage: (average: number) => void;
  onRemove: () => void;
}) {
  const [lower, higher] = [nextAverage(average, false), nextAverage(average, true)];
  return (
    <div className="player-row computer-row" role="group" aria-label="Computer">
      <span className="muted">{place}</span>
      <b>Computer</b>
      <button type="button" className="icon-btn" aria-label="Remove the computer" onClick={onRemove}>
        <X aria-hidden="true" />
      </button>
      <div className="computer-row__level">
        <span aria-live="polite" data-testid="computer-level">
          Level: average {average}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Lower level"
          disabled={lower === null}
          onClick={() => lower !== null && onAverage(lower)}
        >
          <Minus aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Higher level"
          disabled={higher === null}
          onClick={() => higher !== null && onAverage(higher)}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
      <p className="muted computer-row__about">
        {inCricket
          ? `About as good as somebody who averages ${average} in 501. That's an estimate, and one leg can be better or worse.`
          : "Its average with three darts, over many legs. One leg can be better or worse. Professionals average about 95."}
      </p>
    </div>
  );
}
