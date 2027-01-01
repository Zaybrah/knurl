import type { GameCommandInput } from "@knurl/protocol";
import { MAX_LEGS, PRACTICE_ROUNDS, type CheckoutsConfig, type GameConfig, type PracticeConfig } from "@knurl/rules";
import { Button } from "@knurl/ui";
import { Minus, Plus, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { doubleTap } from "../computersTurn";
import { CHECKOUT_RANGE_LABELS } from "../format";
import { recentPlayers, roomGamesUrl, useJson, type GameItem } from "../roomGames";
import {
  averageFrom,
  boardsFor,
  computerIn,
  isPerson,
  isSplit,
  lastBoards,
  nextAverage,
  pickBoard,
  playersOf,
  rowsFrom,
  settle,
  withComputer,
  withPlayer,
  withRecent,
  type Picks,
  type Row,
} from "../setupPlayers";
import { Seg } from "./Seg";

type Play = "match" | "practice";
type Game = number | "cricket";
type Practice = PracticeConfig["game"] | "bobs27" | "clock";
type Range = CheckoutsConfig["range"];

const PRACTICE: readonly { value: Practice; label: string; about: string }[] = [
  {
    value: "checkouts",
    label: "Checkouts",
    about: "Finishing. Ten random numbers, out on a double.",
  },
  {
    value: "121",
    label: "121",
    about:
      "Finishing. Start at 121, with three turns for each number. Made it: one higher. Missed it: one lower. Ten numbers.",
  },
  {
    value: "doubles",
    label: "Weakest doubles",
    about:
      "Doubles. Ten rounds of three darts: six at what look like your three weakest in this room, four at others. Without enough darts here, all doubles get the same chance.",
  },
  {
    value: "bobs27",
    label: "Bob's 27",
    about:
      "Doubles. 21 rounds at D1 to D20, then the bull, starting on 27. A hit adds the double; a round without one takes it off. Out at 0.",
  },
  { value: "clock", label: "Around the clock", about: "Aiming. Hit 1 to 20 in order, and then the bull." },
  { value: "high-score", label: "High score", about: "Scoring. Ten turns, as many points as you can." },
  {
    value: "halve-it",
    label: "Halve it",
    about: "Aiming under pressure. Everyone throws at the same target. Nothing hit: your score is halved.",
  },
  {
    value: "shanghai",
    label: "Shanghai",
    about: "Aiming. Round 1 at the 1, round 2 at the 2, up to 7. A single, double and treble in one turn wins at once.",
  },
];

/** Null when it was a match, or nothing. */
function practiceOf(previous: GameConfig | undefined): Practice | null {
  if (!previous || previous.kind === "x01" || previous.kind === "cricket") return null;
  if (previous.kind === "practice") return previous.game;
  return previous.kind === "checkout" ? "checkouts" : previous.kind;
}

/** In the room of a match between two homes: see useSetupHomes. `here`: the board of this device. */
export interface SetupHomes {
  boards: readonly { board: number; name: string }[];
  here: number;
  /** The other home has been away for a while. */
  isOffline: boolean;
  /** The boards where nobody has been able to enter scores for a while. */
  cantEnter: readonly number[];
}

type StartedConfig = Extract<GameCommandInput, { type: "game.start" }>["config"];

/** A new seed for checkout practice's finishes. */
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

/** The new-game form: match or practice, which game, rules, players in throwing order. */
/** `disabled` while the room connection is not open, so a tap on Start is never lost. */
export function GameSetup({
  previous,
  onStart,
  onCancel,
  disabled = false,
  code,
  aside,
  primary = true,
  homes,
  again,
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
  homes?: SetupHomes | undefined;
  /** Somebody went back to it from the throw for the bull. "here": on this device. */
  again?: "here" | "elsewhere" | undefined;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const rest = useMemo(() => doubleTap(), []);
  useLayoutEffect(() => {
    // Start game can come where a name was.
    if (again) rest.begins();
    if (again === "here") title.current!.focus({ preventScroll: true });
  }, [again, rest]);
  const [play, setPlay] = useState<Play>(practiceOf(previous) ? "practice" : "match");
  const [game, setGame] = useState<Game>(
    previous?.kind === "cricket" ? "cricket" : previous?.kind === "x01" ? previous.startScore : 501,
  );
  const [practice, setPractice] = useState<Practice>(practiceOf(previous) ?? "checkouts");
  const [range, setRange] = useState<Range>(previous && "range" in previous ? previous.range : "low");
  const [turns, setTurns] = useState(previous && "turns" in previous && previous.turns > 1 ? 3 : 1);
  const [clockMode, setClockMode] = useState(previous?.kind === "clock" ? previous.mode : "any");
  const [outMode, setOutMode] = useState(previous?.kind === "x01" ? previous.outMode : "double");
  const [inMode, setInMode] = useState(previous?.kind === "x01" ? previous.inMode : "straight");
  const [mode, setMode] = useState(previous?.kind === "cricket" ? previous.mode : "standard");
  const [legs, setLegs] = useState(previous?.legs ?? 1);
  const [forBull, setForBull] = useState(previous !== undefined && "bull" in previous && previous.bull === true);
  const [rows, setRows] = useState<Row[]>(() => rowsFrom(previous));
  const [picks, setPicks] = useState<Picks>(new Map());
  // Kept while the computer is out of the game, for when it comes back.
  const [average, setAverage] = useState(() => averageFrom(previous));
  const isMatch = play === "match";
  const people = rows.filter(isPerson);
  // Not yet with the computer or between two homes.
  const canThrowForBull = isMatch && !homes && people.length > 1 && !computerIn(rows);

  const { load } = useJson<{ games: GameItem[] }>(code ? roomGamesUrl(code) : null);
  const key = (n: string) => n.trim().toLocaleLowerCase("en");
  const taken = new Set(people.map((p) => key(p.name)));
  const offered = load.kind === "done" ? recentPlayers(load.data.games).filter((n) => !taken.has(key(n))) : [];
  const canAddRecent = withRecent(rows, "") !== null;
  const morePlayers = withPlayer(rows);
  const last = useMemo(
    () =>
      lastBoards([
        // Known at once, before the list is there.
        ...(previous ? [{ players: previous.players, config: previous }] : []),
        ...(load.kind === "done" ? load.data.games : []),
      ]),
    [previous, load],
  );
  // In practice everybody is where it's set up.
  const boards = homes && (isMatch ? boardsFor(rows, { ...homes, last, picks }) : rows.map(() => homes.here));
  const split = boards !== undefined && isSplit(rows, boards);
  const withIt = isMatch && !split ? withComputer(rows, average) : null;
  const other = homes?.boards.find((b) => b.board !== homes.here && b.name !== "");
  const place = (row: Row, now: ReturnType<typeof settle>) => {
    setRows(rows.map((r) => (r === row ? now.row : r)));
    setPicks(now.picks);
  };
  const remove = (row: Row) => setRows(rows.filter((r) => r !== row));
  const setLevel = (row: Row, next: number) => {
    setAverage(next);
    setRows(rows.map((r) => (r === row ? { average: next } : r)));
  };

  const practiceConfig = (players: string[], at: { boards?: number[] }): StartedConfig => {
    if (practice === "bobs27") return { kind: "bobs27", players, legs: 1, ...at };
    if (practice === "clock") return { kind: "clock", players, mode: clockMode, legs, ...at };
    // The server deals the doubles.
    if (practice !== "checkouts") return { kind: "practice", game: practice, players, ...at };
    const dealt = { players, rounds: PRACTICE_ROUNDS, seed: newSeed(), legs: 1, ...at };
    // The older kind, which every version can show, as long as it can have these settings.
    return range !== "all" && turns === 1
      ? { kind: "checkout", range, ...dealt }
      : { kind: "practice", game: "checkouts", range, turns, ...dealt };
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled || !rest.isOver()) return;
    const who = playersOf(rows, isMatch, boards);
    if (!who) return;
    const names = who.players;
    const at = who.boards && { boards: who.boards };
    // Rows without a name don't play.
    const bull = forBull && canThrowForBull && names.length > 1 && { bull: true as const };
    onStart({
      type: "game.start",
      config:
        play === "practice"
          ? practiceConfig(names, at || {})
          : game === "cricket"
            ? { kind: "cricket", ...who, mode, legs, ...bull }
            : { kind: "x01", ...who, startScore: game, outMode, inMode, legs, ...bull },
    });
  };

  const legsChoice = (
    <div className="stack" style={{ gap: "var(--k-space-2)" }}>
      <span className="label" id="legs-label">
        Legs
      </span>
      <div className="player-row" style={{ gridTemplateColumns: "1fr auto auto", paddingBlock: "var(--k-space-1)" }}>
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
  );

  return (
    // Three parts: one column on a phone (the parts add no boxes there); the TV lays them out side by side.
    <form className="stack-lg setup-form" onSubmit={submit} aria-label="New game">
      <div className="setup-part setup-settings">
        <h1 className="phone-title" ref={title} tabIndex={-1}>
          New game
        </h1>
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
            <Seg<Practice>
              label="Game"
              className="seg-block"
              value={practice}
              onChange={setPractice}
              options={PRACTICE}
            />
            <p className="muted" data-testid="practice-about">
              {PRACTICE.find((p) => p.value === practice)!.about}
            </p>
            {practice === "clock" && (
              <div className="setup-pair setup-pair--practice">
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
                {legsChoice}
              </div>
            )}
            {practice === "checkouts" && (
              <div className="setup-pair setup-pair--practice is-full">
                <Seg<Range>
                  label="Finishes"
                  className="seg-tight"
                  value={range}
                  onChange={setRange}
                  options={(["low", "mid", "high", "all"] as const).map((r) => ({
                    value: r,
                    label: CHECKOUT_RANGE_LABELS[r],
                  }))}
                />
                <Seg
                  label="Turns for each"
                  value={turns}
                  onChange={setTurns}
                  options={[
                    { value: 1, label: "One" },
                    { value: 3, label: "Three" },
                  ]}
                />
              </div>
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
        {isMatch && (
          <div className="setup-pair setup-pair--legs">
            {legsChoice}
            {canThrowForBull && (
              <div className="setup-bull">
                <Seg
                  label="Throw for the bull"
                  value={forBull ? "yes" : "no"}
                  onChange={(v) => setForBull(v === "yes")}
                  options={[
                    { value: "no", label: "No" },
                    { value: "yes", label: "Yes" },
                  ]}
                />
                {forBull && <p className="muted setup-bull__how">One dart each. The closest to the middle starts.</p>}
              </div>
            )}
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
                    onFocus={() => place(row, settle(row, picks))}
                    onChange={(e) => setRows(rows.map((r) => (r === row ? { ...row, name: e.target.value } : r)))}
                  />
                  {people.length > 1 ? (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove player ${i + 1}${isMatch && other && boards ? `, ${homes.boards.find((b) => b.board === boards[i])?.name}` : ""}`}
                      onClick={() => remove(row)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  ) : (
                    <span />
                  )}
                  {isMatch && homes && other && boards && (
                    <PlayersBoard
                      name={row.name.trim() || `player ${i + 1}`}
                      board={boards[i]!}
                      homes={homes}
                      cantEnter={row.name.trim() !== "" && homes.cantEnter.includes(boards[i]!)}
                      onChange={(board) => place(row, pickBoard(row, board, picks))}
                    />
                  )}
                </div>
              ) : split ? (
                <p key={i} className="muted">
                  The computer can&apos;t play from two homes yet.
                </p>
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
        {isMatch && other && split && homes?.isOffline && (
          <p className="setup-note">
            {other.name} isn&apos;t connected.
            {homes.here === 1 && " To play without them, choose Play at home again first."}
          </p>
        )}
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

function PlayersBoard({
  name,
  board,
  homes: { boards },
  cantEnter,
  onChange,
}: {
  name: string;
  board: number;
  homes: SetupHomes;
  cantEnter: boolean;
  onChange: (board: number) => void;
}) {
  return (
    <>
      <label className="player-board">
        <span className="muted">At</span>
        <select aria-label={`Board of ${name}`} value={board} onChange={(e) => onChange(Number(e.target.value))}>
          {boards.map((b) => (
            <option key={b.board} value={b.board}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      {cantEnter && (
        <p className="setup-note player-board__note">
          Nobody can enter scores at {boards.find((b) => b.board === board)?.name} yet. They need a remote or a camera
          phone.
        </p>
      )}
    </>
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
