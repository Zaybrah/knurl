import { playerStats, rematchConfig, type Dart, type GameState } from "@knurl/rules";
import { Board, Button, DartSlots, Legs, Score, spokenSegment, type BoardSelection } from "@knurl/ui";
import { Undo2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { PhoneBar } from "../components/Bars";
import { GameSetup } from "../components/GameSetup";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { currentTurn, gameLabel, oneDecimal, scoreOf, slotsFor, turnAt } from "../format";
import { parseTypedDart } from "../typedDart";
import { useRoom } from "../useRoom";

/** What the remote announces to screen readers after each change: the last dart, and the result. */
function liveText(game: GameState): string {
  const players = game.log.config.players;
  const turn = currentTurn(game);
  const last = turn.darts.at(-1);
  const score = scoreOf(game, game.currentPlayer);
  const dart = last ? `Dart ${turn.darts.length}, ${spokenSegment(last.segment)}${turn.bust ? ", bust" : ""}.` : "";
  if (game.finished) return `${dart} ${players[game.winner!]} wins.`.trim();
  if (game.legWinner !== null) return `${dart} ${players[game.legWinner]} wins leg ${game.leg + 1}.`;
  if (!last) return `${players[game.currentPlayer]} to throw.`;
  const rest = game.kind === "x01" ? `${score} left.` : `${score} points.`;
  const checkout =
    game.kind === "x01" && game.checkout ? ` Checkout ${game.checkout.map(spokenSegment).join(", ")}.` : "";
  return `${dart} ${rest}${checkout}`;
}

/** Request ids for Next player, so a refusal from the server can be matched to it. */
let nextSeq = 0;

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
  // Put back only applies to the turn it came from: same game, same turn, same number of darts.
  const [toast, setToast] = useState<{
    text: string;
    putBack?: { dart: Dart; game: string; turn: number; darts: number };
  } | null>(null);
  const [toastHeld, setToastHeld] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const [typedOpen, setTypedOpen] = useState(false);
  // A selection only counts while its dart still exists in the same game; undo, takeout, a new
  // game or a change from another device can remove it.
  const selected =
    selection && game && snapshot?.id === selection.game && turnAt(game, selection.turn)?.darts[selection.index]
      ? selection
      : null;
  if (selection && !selected) setSelection(null);
  // After Next player the board opens at once, without waiting for the new visit to arrive: the server
  // applies this phone's messages in order, so a dart sent now lands in the next visit. On a slow network
  // several Nexts can be on the way, so this holds the visit the last one leads to, and ends once the
  // state gets there (or the game changes).
  const [nextTo, setNextTo] = useState<{ game: string; turn: number } | null>(null);
  const nextPending = nextTo !== null && snapshot?.id === nextTo.game && snapshot.summary.turnIndex < nextTo.turn;
  if (nextTo && !nextPending) setNextTo(null);
  // If the server refuses a Next (busy room, match too long), that visit never comes: close the board
  // again. The bar shows the server's message.
  const [seenRefusal, setSeenRefusal] = useState(room.refused);
  if (room.refused !== seenRefusal) {
    setSeenRefusal(room.refused);
    // "*": the connection's rate limit dropped messages unread, so the Next may be among them.
    if (room.refused && (room.refused.id === "*" || room.refused.id.startsWith("next-"))) setNextTo(null);
  }

  useEffect(() => {
    // Paused while the toast is hovered or focused, so there is time to reach Put back.
    if (!toast || toastHeld) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast, toastHeld]);

  if (room.status === "no-room" || room.status === "room-full" || room.status === "outdated")
    return <RoomUnavailable code={code} status={room.status} />;
  const connected = room.status === "open";
  const live = game ? liveText(game) : "";
  // One live region outside both layouts, so the switch to the win screen keeps it and its news is read.
  const region = (
    <p className="k-sr" aria-live="polite">
      {live}
    </p>
  );

  if (!game || game.finished) {
    return (
      <>
        {region}
        <main className="phone">
          <PhoneBar code={code} room={room} />
          {game?.finished && (
            <section className="stack" aria-label="Result">
              <h2 className="phone-title" data-testid="winner">
                {game.log.config.players[game.winner!]} wins
              </h2>
              <p className="muted">
                {playerStats(game)
                  .map((s) =>
                    game.kind === "x01"
                      ? `${s.name} ${oneDecimal(s.threeDartAverage)} avg`
                      : `${s.name} ${s.marksPerRound.toFixed(2)} MPR`,
                  )
                  .join(" · ")}
                . The full stats are on the scoreboard.
              </p>
              <Button
                variant="primary"
                size="lg"
                block
                disabled={!connected}
                onClick={() => send({ type: "game.start", config: rematchConfig(game.log.config) })}
              >
                Rematch
              </Button>
              {game.log.config.players.length > 1 && (
                <p className="muted">
                  Same game, {game.log.config.players[1]} throws first. Or set up a new one below.
                </p>
              )}
            </section>
          )}
          <GameSetup key={snapshot?.id ?? "none"} previous={game?.log.config} onStart={send} disabled={!connected} />
        </main>
      </>
    );
  }

  const players = game.log.config.players;
  const current = currentTurn(game);
  const previous = game.previousTurn ?? undefined;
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
    // Which visit an undo leads to depends on what is still on the way, so wait for the server's state.
    setNextTo(null);
    if (lastDart) {
      const back: Dart = { segment: lastDart.segment };
      if (lastDart.x !== undefined && lastDart.y !== undefined) {
        back.x = lastDart.x;
        back.y = lastDart.y;
      }
      setToast({
        text: `Removed ${lastDart.segment}`,
        putBack: { dart: back, game: snapshot!.id, turn: game.turnIndex, darts: current.darts.length - 1 },
      });
    } else if (previous) {
      setToast({ text: `Back to ${players[previous.player]}'s turn` });
    }
    send({ type: "undo" });
  };
  const next = () => {
    setSelection(null);
    setToast(null);
    // Always, even if this phone has not yet seen the visit close: the tap after Next must not be lost.
    setNextTo({ game: snapshot!.id, turn: (nextPending ? nextTo.turn : game.turnIndex) + 1 });
    send({ type: "takeout", id: `next-${++nextSeq}` });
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

  // The board takes taps while a dart can go in: during a visit, or to correct a dart.
  const boardActive = connected && (!game.turnClosed || selected !== null || nextPending);
  const canPutBack =
    connected &&
    !!toast?.putBack &&
    toast.putBack.game === snapshot?.id &&
    toast.putBack.turn === game.turnIndex &&
    toast.putBack.darts === current.darts.length;
  const score = scoreOf(game, game.currentPlayer);

  return (
    <>
      {region}
      <main className="phone phone--fill">
        <PhoneBar
          code={code}
          room={room}
          context={`${gameLabel(game.log.config).split(" · ")[0]}${game.legsToWin > 1 ? ` · Leg ${game.leg + 1}` : ""}`}
        />
        <div className="remote-head" data-testid="remote-player">
          <div>
            <div className="remote-name row">
              {players[game.currentPlayer]}
              {game.legsToWin > 1 && (
                <span style={{ fontSize: "var(--k-text-sm)" }}>
                  <Legs won={game.legsWon[game.currentPlayer]!} of={game.legsToWin} />
                </span>
              )}
            </div>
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
                darts={slotsFor(previous, game.kind, true)}
                selected={selected?.turn === previous.turn ? selected.index : undefined}
                onSlotClick={connected ? select(previous.turn) : undefined}
                label={`Last visit, ${players[previous.player]}`}
              />
            </>
          ) : (
            <span className="label">First visit of the game</span>
          )}
        </div>
        {/* One fixed slot for the hint or the undo toast: neither ever covers the board or the actions. */}
        <div className="remote-status" role="status" aria-live="polite">
          {toast ? (
            <div
              className="k-toast"
              onMouseEnter={() => setToastHeld(true)}
              onMouseLeave={() => setToastHeld(false)}
              onFocus={() => setToastHeld(true)}
              onBlur={() => setToastHeld(false)}
            >
              <span>{toast.text}</span>
              {canPutBack && (
                <button
                  type="button"
                  onClick={() => {
                    const d = toast.putBack!.dart;
                    setToast(null);
                    setToastHeld(false);
                    send({ type: "throw", dart: d });
                    document.getElementById("remote-undo")?.focus();
                  }}
                >
                  Put back
                </button>
              )}
            </div>
          ) : (
            <p className={`remote-hint${selected ? " is-correcting" : ""}`} data-testid="remote-hint">
              {!connected
                ? "Tapping is paused until the connection is back"
                : selected
                  ? `Tap where dart ${selected.index + 1} really landed, or tap it again to cancel`
                  : nextPending
                    ? "Tap where the dart landed"
                    : game.legWinner !== null
                      ? `${players[game.legWinner]} wins leg ${game.leg + 1}. Start the next leg when ready`
                      : current.bust
                        ? "Bust. Darts out, then Next player"
                        : game.turnClosed
                          ? "Visit done. Darts out, then Next player"
                          : "Tap where the dart landed"}
            </p>
          )}
        </div>
        <div className="remote-board" aria-disabled={!boardActive}>
          <Board
            onSelect={boardActive ? onBoard : undefined}
            quiet={!boardActive}
            hit={lastDart && !selected ? [lastDart.segment] : []}
            marks={current.darts.map((d, i) => ({ segment: d.segment, label: String(i + 1) }))}
            label={
              selected
                ? `Dartboard. Tap where dart ${selected.index + 1} landed.`
                : "Dartboard. Tap where the dart landed."
            }
          />
        </div>
        <div className="remote-actions">
          <Button id="remote-undo" onClick={undo} disabled={!connected}>
            <Undo2 aria-hidden="true" /> Undo
          </Button>
          <Button onClick={() => enter({ segment: "MISS" })} disabled={!connected}>
            Miss
          </Button>
          <Button variant="primary" onClick={next} disabled={!connected}>
            {game.legWinner !== null ? "Next leg" : "Next player"}
          </Button>
        </div>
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
    </>
  );
}
