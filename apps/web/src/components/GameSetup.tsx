import type { GameCommandInput } from "@knurl/protocol";
import { MAX_LEGS, MAX_PLAYERS, type GameConfig } from "@knurl/rules";
import { Button } from "@knurl/ui";
import { Minus, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { CHECKOUT_RANGE_LABELS } from "../format";
import { recentPlayers, roomGamesUrl, useJson, type GameItem } from "../roomGames";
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
  const [players, setPlayers] = useState<string[]>(previous?.players ?? ["Player 1", "Player 2"]);

  const { load } = useJson<{ games: GameItem[] }>(code ? roomGamesUrl(code) : null);
  const key = (n: string) => n.trim().toLocaleLowerCase("en");
  const taken = new Set(players.map(key));
  const offered = load.kind === "done" ? recentPlayers(load.data.games).filter((n) => !taken.has(key(n))) : [];
  // A recent player takes the first empty or "Player 2"-style place, else a new one.
  const free = players.findIndex((p) => p.trim() === "" || /^Player \d+$/i.test(p.trim()));
  const addRecent = (name: string) =>
    setPlayers(free >= 0 ? players.map((p, i) => (i === free ? name : p)) : [...players, name]);
  const canAdd = free >= 0 || players.length < MAX_PLAYERS;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    const names = players.map((p) => p.trim()).filter(Boolean);
    if (names.length === 0) return;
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
            ? { kind: "cricket", players: names, mode, legs }
            : { kind: "x01", players: names, startScore: game, outMode, inMode, legs },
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
                <button key={n} type="button" className="chip" disabled={!canAdd} onClick={() => addRecent(n)}>
                  <Plus aria-hidden="true" /> {n}
                </button>
              ))}
            </div>
          )}
          <div className="players">
            {players.map((p, i) => (
              <div key={i} className="player-row">
                <span className="muted">{i + 1}</span>
                <input
                  className="input"
                  aria-label={`Player ${i + 1} name`}
                  value={p}
                  maxLength={24}
                  onChange={(e) => setPlayers(players.map((x, j) => (j === i ? e.target.value : x)))}
                />
                {players.length > 1 ? (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove player ${i + 1}`}
                    onClick={() => setPlayers(players.filter((_, j) => j !== i))}
                  >
                    <X aria-hidden="true" />
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
            {players.length < MAX_PLAYERS && (
              <Button variant="ghost" block onClick={() => setPlayers([...players, `Player ${players.length + 1}`])}>
                <Plus aria-hidden="true" /> Add player
              </Button>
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
