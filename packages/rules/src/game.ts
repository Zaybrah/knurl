import { cricketScorer } from "./cricket";
import { replay, type Replay } from "./engine";
import { x01Scorer } from "./x01";
import {
  DARTS_PER_TURN,
  GameError,
  MAX_PLAYERS,
  MAX_START_SCORE,
  MIN_START_SCORE,
  MIN_PLAYERS,
  type Dart,
  type GameConfig,
  type GameLog,
  type GameState,
  type TurnSummary,
} from "./types";

export function validateConfig(config: GameConfig): void {
  const { players } = config;
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new GameError("invalid-config", `A game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  if (players.some((p) => p.trim() === "")) throw new GameError("invalid-config", "Player names cannot be empty");
  if (
    config.kind === "x01" &&
    (!Number.isInteger(config.startScore) || config.startScore < MIN_START_SCORE || config.startScore > MAX_START_SCORE)
  ) {
    throw new GameError(
      "invalid-config",
      `Start score must be a whole number from ${MIN_START_SCORE} to ${MAX_START_SCORE}`,
    );
  }
}

export function newGame(config: GameConfig): GameLog {
  validateConfig(config);
  return { config, turns: [[]] };
}

/** Derives the full game state from a log. Pure; call it again after every change. */
export function gameState(log: GameLog): GameState {
  const { config } = log;
  const n = config.players.length;
  if (config.kind === "x01") {
    const x = x01Scorer(config);
    const r = replay(log.turns, n, x.scorer);
    const base = common(log, r);
    const last = r.turns[r.turns.length - 1]!;
    const checkout =
      base.finished || base.turnClosed ? null : x.checkoutFor(base.currentPlayer, DARTS_PER_TURN - last.raw.length);
    return { kind: "x01", ...base, remaining: x.remaining, opened: x.opened, checkout };
  }
  const c = cricketScorer(config);
  const r = replay(log.turns, n, c.scorer);
  return { kind: "cricket", ...common(log, r), marks: c.marks, points: c.points };
}

function common(log: GameLog, r: Replay) {
  const n = log.config.players.length;
  const turns: TurnSummary[] = r.turns.map((t, i) => ({
    turn: i,
    player: i % n,
    darts: t.darts,
    scored: t.scored,
    bust: t.bust,
    win: t.win,
    closed: t.closed,
  }));
  const turnIndex = turns.length - 1;
  const normalised: GameLog = { config: log.config, turns: r.turns.map((t) => t.raw) };
  return {
    log: normalised,
    turns,
    turnIndex,
    currentPlayer: turnIndex % n,
    round: Math.floor(turnIndex / n) + 1,
    turnClosed: turns[turnIndex]!.closed,
    finished: r.winner !== null,
    winner: r.winner,
  };
}

function cleanDart(d: Dart): Dart {
  const out: Dart = { segment: d.segment };
  if (d.x !== undefined && d.y !== undefined) {
    out.x = d.x;
    out.y = d.y;
  }
  return out;
}

/** Records a dart for the current player. */
export function throwDart(log: GameLog, dart: Dart): GameLog {
  const s = gameState(log);
  if (s.finished) throw new GameError("game-finished", "The game is over");
  if (s.turnClosed) throw new GameError("turn-closed", "This turn is complete; take the darts out first");
  const turns = s.log.turns.map((t) => [...t]);
  turns[turns.length - 1]!.push(cleanDart(dart));
  return gameState({ config: log.config, turns }).log;
}

/** Ends the current turn (darts taken out); unthrown darts count as misses. */
export function takeout(log: GameLog): GameLog {
  const s = gameState(log);
  if (s.finished) throw new GameError("game-finished", "The game is over");
  return gameState({ config: log.config, turns: [...s.log.turns, []] }).log;
}

/** Replaces one dart anywhere in the game. Later darts that no longer count (after a new bust or win) are dropped. */
export function correctDart(log: GameLog, turn: number, index: number, dart: Dart): GameLog {
  const s = gameState(log);
  const t = s.log.turns[turn];
  if (!t || index < 0 || index >= t.length)
    throw new GameError("no-such-dart", `No dart ${index + 1} in turn ${turn + 1}`);
  const turns = s.log.turns.map((x) => [...x]);
  turns[turn]![index] = cleanDart(dart);
  return gameState({ config: log.config, turns }).log;
}

/** Removes the last dart, or undoes the last takeout (including the misses it filled in). */
export function undo(log: GameLog): GameLog {
  const s = gameState(log);
  const turns = s.log.turns.map((t) => [...t]);
  const last = turns[turns.length - 1]!;
  if (last.length > 0) {
    last.pop();
  } else if (turns.length > 1) {
    turns.pop();
    const prev = turns[turns.length - 1]!;
    while (prev.length > 0 && prev[prev.length - 1]!.auto) prev.pop();
  } else {
    throw new GameError("nothing-to-undo", "Nothing to undo");
  }
  return gameState({ config: log.config, turns }).log;
}
