import type { Dart } from "@knurl/rules";
import { Board, Button, DartSlots, Score, spokenSegment, type BoardSelection } from "@knurl/ui";
import { Undo2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { PhoneBar } from "../components/Bars";
import { GameSetup } from "../components/GameSetup";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { gameLabel, scoreOf, slotsFor } from "../format";
import { parseTypedDart } from "../typedDart";
import { useRoom } from "../useRoom";

interface SlotRef {
  turn: number;
  index: number;
  game: string;
}

export function Remote({ code }: { code: string }) {
  const room = useRoom(code, "remote");
  const { game, snapshot, send } = room;
  // Two-tap correction: tap a dart slot, then tap where the dart really landed.
  const [selection, setSelection] = useState<SlotRef | null>(null);
  const [toast, setToast] = useState<{ text: string; putBack?: Dart } | null>(null);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const [typedOpen, setTypedOpen] = useState(false);
  // A selection only counts while its dart still exists in the same game; undo, takeout, a new
  // game or a change from another device can remove it.
  const selected =
    selection && snapshot?.id === selection.game && snapshot.turns[selection.turn]?.[selection.index]
      ? selection
      : null;
  if (selection && !selected) setSelection(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  if (room.status === "no-room" || room.status === "room-full")
    return <RoomUnavailable code={code} status={room.status} />;
  const connected = room.status === "open";

  if (!game || game.finished) {
    return (
      <main className="phone">
        <PhoneBar code={code} room={room} />
        {game?.finished && (
          <section className="stack" aria-label="Result">
            <h2 className="phone-title" data-testid="winner">
              {game.log.config.players[game.winner!]} wins
            </h2>
            <p className="muted">The full stats are on the scoreboard.</p>
          </section>
        )}
        <GameSetup key={snapshot?.id ?? "none"} previous={game?.log.config} onStart={send} disabled={!connected} />
      </main>
    );
  }

  const players = game.log.config.players;
  const current = game.turns[game.turnIndex]!;
  const previous = game.turnIndex > 0 ? game.turns[game.turnIndex - 1] : undefined;
  const lastDart = current.darts.at(-1);

  const enter = (dart: Dart) => {
    setToast(null);
    if (selected) send({ type: "correct", turn: selected.turn, index: selected.index, dart });
    else send({ type: "throw", dart });
    setSelection(null);
  };
  const onBoard = (s: BoardSelection) => enter({ segment: s.segment, x: s.x, y: s.y });
  const undo = () => {
    setSelection(null);
    if (lastDart) {
      const back: Dart = { segment: lastDart.segment };
      if (lastDart.x !== undefined && lastDart.y !== undefined) {
        back.x = lastDart.x;
        back.y = lastDart.y;
      }
      setToast({ text: `Removed ${lastDart.segment}`, putBack: back });
    } else if (previous) {
      setToast({ text: `Back to ${players[previous.player]}'s turn` });
    }
    send({ type: "undo" });
  };
  const next = () => {
    setSelection(null);
    setToast(null);
    send({ type: "takeout" });
  };
  const submitTyped = (e: FormEvent) => {
    e.preventDefault();
    const segment = parseTypedDart(typed);
    if (!segment) return setTypedError(true);
    setTypedError(false);
    setTyped("");
    enter({ segment });
  };
  const select = (turn: number) => (index: number) =>
    setSelection(selected?.turn === turn && selected.index === index ? null : { turn, index, game: snapshot!.id });

  const score = scoreOf(game, game.currentPlayer);
  const announcement = lastDart
    ? `Dart ${current.darts.length}, ${spokenSegment(lastDart.segment)}${current.bust ? ", bust" : ""}. ${
        game.kind === "x01" ? `${score} left.` : `${score} points.`
      }${game.kind === "x01" && game.checkout ? ` Checkout ${game.checkout.map(spokenSegment).join(", ")}.` : ""}`
    : `${players[game.currentPlayer]} to throw.`;

  return (
    <main className="phone phone--fill">
      <PhoneBar code={code} room={room} context={gameLabel(game.log.config).split(" · ")[0]} />
      <div className="remote-head" data-testid="remote-player">
        <div>
          <div className="remote-name">{players[game.currentPlayer]}</div>
          <Score
            size="phone"
            value={score}
            label={
              game.kind === "x01"
                ? `${players[game.currentPlayer]}, ${score} left`
                : `${players[game.currentPlayer]}, ${score} points`
            }
          />
        </div>
        {game.kind === "x01" && game.checkout && (
          <div className="remote-checkout">
            <span className="label">Checkout</span>
            <b>{game.checkout.join(" ")}</b>
          </div>
        )}
      </div>
      <DartSlots
        darts={slotsFor(current, game.kind)}
        current={game.turnClosed ? undefined : current.darts.length}
        selected={selected?.turn === game.turnIndex ? selected.index : undefined}
        onSlotClick={connected ? select(game.turnIndex) : undefined}
        label="This visit"
      />
      {/* Always the same height, so the board never moves under a thumb between darts. */}
      <div className="last-visit">
        {previous ? (
          <>
            <span className="label">Last visit · {players[previous.player]}</span>
            <DartSlots
              darts={slotsFor(previous, game.kind)}
              selected={selected?.turn === previous.turn ? selected.index : undefined}
              onSlotClick={connected ? select(previous.turn) : undefined}
              label={`Last visit, ${players[previous.player]}`}
            />
          </>
        ) : (
          <span className="label">First visit of the game</span>
        )}
      </div>
      <p className={`remote-hint${selected ? " is-correcting" : ""}`} data-testid="remote-hint">
        {selected
          ? `Tap where dart ${selected.index + 1} really landed`
          : current.bust
            ? "Bust. Darts out, then Next player"
            : game.turnClosed
              ? "Visit done. Darts out, then Next player"
              : "Tap where the dart landed"}
      </p>
      <div className="remote-board">
        <Board
          onSelect={connected ? onBoard : undefined}
          hit={lastDart && !selected ? [lastDart.segment] : []}
          marks={current.darts.map((d, i) => ({ segment: d.segment, label: String(i + 1) }))}
          label={
            selected
              ? `Dartboard. Tap where dart ${selected.index + 1} landed.`
              : "Dartboard. Tap where the dart landed."
          }
        />
      </div>
      {toast && (
        <div className="k-toast remote-toast" role="status">
          <span>{toast.text}</span>
          {toast.putBack && (
            <button
              type="button"
              onClick={() => {
                const d = toast.putBack!;
                setToast(null);
                send({ type: "throw", dart: d });
              }}
            >
              Put back
            </button>
          )}
        </div>
      )}
      <div className="remote-actions">
        <Button onClick={undo} disabled={!connected}>
          <Undo2 aria-hidden="true" /> Undo
        </Button>
        <Button onClick={() => enter({ segment: "MISS" })} disabled={!connected}>
          Miss
        </Button>
        <Button variant="primary" onClick={next} disabled={!connected}>
          Next player
        </Button>
      </div>
      <p className="k-sr" aria-live="polite">
        {announcement}
      </p>
      <div className="remote-more">
        <details open={typedOpen} onToggle={(e) => setTypedOpen(e.currentTarget.open)}>
          <summary className="label">Type a dart</summary>
          <form className="typed" onSubmit={submitTyped}>
            <input
              className="input"
              aria-label="Type a dart"
              aria-invalid={typedError}
              aria-describedby="typed-help"
              placeholder="Type a dart: T20, D16, 25, 50, M"
              value={typed}
              autoCapitalize="characters"
              autoComplete="off"
              onChange={(e) => {
                setTyped(e.target.value);
                setTypedError(false);
              }}
              disabled={!connected}
            />
            <Button type="submit" disabled={!connected}>
              Enter
            </Button>
          </form>
          <p
            id="typed-help"
            className={typedError ? "label" : "k-sr"}
            style={typedError ? { color: "var(--k-bad)" } : undefined}
          >
            {typedError
              ? "Type a segment like T20, D16, S5, 25, 50 or M."
              : "Segments like T20, D16, S5, 25 for the single bull, 50 for the bull, M for a miss."}
          </p>
        </details>
        <details>
          <summary className="label">Game options</summary>
          <Button
            variant="danger"
            onClick={() => {
              if (confirm("End this game without a winner?")) {
                setSelection(null);
                send({ type: "game.abandon" });
              }
            }}
          >
            End game
          </Button>
        </details>
      </div>
    </main>
  );
}
