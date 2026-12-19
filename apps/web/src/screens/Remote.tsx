import { useState } from "react";
import { BoardSvg, type BoardTap } from "../components/BoardSvg";
import { DartSlots, type SlotRef } from "../components/DartSlots";
import { GameSetup } from "../components/GameSetup";
import { StatusBar } from "../components/StatusBar";
import { useRoom } from "../useRoom";
import { NoRoom } from "./Scoreboard";

export function Remote({ code }: { code: string }) {
  const room = useRoom(code, "remote");
  const { game, send } = room;
  // Two-tap correction: tap a dart slot, then tap where the dart really landed.
  const [selected, setSelected] = useState<SlotRef | null>(null);
  if (room.status === "no-room") return <NoRoom code={code} />;

  const score = (t: BoardTap | { segment: "MISS" }) => {
    const dart = "x" in t ? { segment: t.segment, x: t.x, y: t.y } : { segment: t.segment };
    if (selected) {
      send({ type: "correct", turn: selected.turn, index: selected.index, dart });
      setSelected(null);
    } else {
      send({ type: "throw", dart });
    }
  };

  if (!game || game.finished) {
    return (
      <main className="remote">
        <StatusBar code={code} room={room} />
        {game?.finished && <h2 data-testid="winner">{game.log.config.players[game.winner!]} wins!</h2>}
        <GameSetup previous={game?.log.config} onStart={send} />
      </main>
    );
  }

  const players = game.log.config.players;
  const current = game.turns[game.turnIndex]!;
  const previous = game.turnIndex > 0 ? game.turns[game.turnIndex - 1] : undefined;
  return (
    <main className="remote">
      <StatusBar code={code} room={room} />
      <h2 data-testid="remote-player">
        {players[game.currentPlayer]}
        {game.kind === "x01" ? ` · ${game.remaining[game.currentPlayer]}` : ` · ${game.points[game.currentPlayer]} pts`}
      </h2>
      {game.kind === "x01" && game.checkout && <p>Checkout: {game.checkout.join(" ")}</p>}
      <DartSlots
        turn={game.turnIndex}
        darts={current.darts}
        selected={selected}
        onSelect={setSelected}
        label="This turn"
      />
      {previous && (
        <DartSlots
          turn={previous.turn}
          darts={previous.darts}
          selected={selected}
          onSelect={setSelected}
          label={`Last: ${players[previous.player]}`}
        />
      )}
      <p className="hint">
        {selected
          ? `Correcting dart ${selected.index + 1}: tap where it landed`
          : game.turnClosed
            ? current.bust
              ? "Bust! Take the darts out, then Next"
              : "Turn complete: take the darts out, then Next"
            : "Tap where the dart landed"}
      </p>
      <BoardSvg onTap={score} />
      <div className="actions">
        <button type="button" onClick={() => score({ segment: "MISS" })}>
          Miss
        </button>
        <button type="button" onClick={() => send({ type: "undo" })}>
          Undo
        </button>
        <button
          type="button"
          className={game.turnClosed ? "primary" : undefined}
          onClick={() => send({ type: "takeout" })}
        >
          Next player
        </button>
      </div>
      <details>
        <summary>Game options</summary>
        <button
          type="button"
          onClick={() => {
            if (confirm("End this game without a winner?")) send({ type: "game.abandon" });
          }}
        >
          End game
        </button>
      </details>
    </main>
  );
}
