import type { GameCommandInput } from "@knurl/protocol";
import { MAX_PLAYERS, type GameConfig } from "@knurl/rules";
import { useState, type FormEvent } from "react";

/** Form to start an X01 or Cricket game. */
export function GameSetup({
  previous,
  onStart,
}: {
  previous?: GameConfig | undefined;
  onStart: (c: GameCommandInput) => void;
}) {
  const [kind, setKind] = useState<GameConfig["kind"]>(previous?.kind ?? "x01");
  const [startScore, setStartScore] = useState(previous?.kind === "x01" ? previous.startScore : 501);
  const [outMode, setOutMode] = useState(previous?.kind === "x01" ? previous.outMode : "double");
  const [inMode, setInMode] = useState(previous?.kind === "x01" ? previous.inMode : "straight");
  const [mode, setMode] = useState(previous?.kind === "cricket" ? previous.mode : "standard");
  const [players, setPlayers] = useState<string[]>(previous?.players ?? ["Player 1", "Player 2"]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const names = players.map((p) => p.trim()).filter(Boolean);
    if (names.length === 0) return;
    onStart({
      type: "game.start",
      config: kind === "x01" ? { kind, players: names, startScore, outMode, inMode } : { kind, players: names, mode },
    });
  };

  return (
    <form className="setup" onSubmit={submit} aria-label="New game">
      <h2>New game</h2>
      <fieldset>
        <legend>Game</legend>
        <label>
          <input type="radio" name="kind" checked={kind === "x01"} onChange={() => setKind("x01")} /> X01
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === "cricket"} onChange={() => setKind("cricket")} /> Cricket
        </label>
      </fieldset>
      {kind === "x01" ? (
        <fieldset>
          <legend>X01 options</legend>
          <label>
            Start score{" "}
            <select value={startScore} onChange={(e) => setStartScore(Number(e.target.value))}>
              {[101, 301, 501, 701, 901].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label>
            Out{" "}
            <select value={outMode} onChange={(e) => setOutMode(e.target.value as typeof outMode)}>
              <option value="double">Double out</option>
              <option value="master">Master out</option>
              <option value="straight">Straight out</option>
            </select>
          </label>
          <label>
            In{" "}
            <select value={inMode} onChange={(e) => setInMode(e.target.value as typeof inMode)}>
              <option value="straight">Straight in</option>
              <option value="double">Double in</option>
            </select>
          </label>
        </fieldset>
      ) : (
        <fieldset>
          <legend>Cricket options</legend>
          <label>
            <input type="radio" name="mode" checked={mode === "standard"} onChange={() => setMode("standard")} />{" "}
            Standard
          </label>
          <label>
            <input type="radio" name="mode" checked={mode === "cutthroat"} onChange={() => setMode("cutthroat")} />{" "}
            Cut-throat
          </label>
        </fieldset>
      )}
      <fieldset>
        <legend>Players</legend>
        {players.map((p, i) => (
          <div key={i} className="row">
            <input
              aria-label={`Player ${i + 1} name`}
              value={p}
              maxLength={24}
              onChange={(e) => setPlayers(players.map((x, j) => (j === i ? e.target.value : x)))}
            />
            {players.length > 1 && (
              <button
                type="button"
                aria-label={`Remove player ${i + 1}`}
                onClick={() => setPlayers(players.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            )}
          </div>
        ))}
        {players.length < MAX_PLAYERS && (
          <button type="button" onClick={() => setPlayers([...players, `Player ${players.length + 1}`])}>
            Add player
          </button>
        )}
      </fieldset>
      <button type="submit" className="primary">
        Start game
      </button>
    </form>
  );
}
