import { bobs27Scorer } from "./bobs27";
import { CHECKOUT_RANGES, MAX_CHECKOUT_ROUNDS } from "./checkout-practice";
import { clockScorer } from "./clock";
import { MAX_COMPUTER_AVERAGE, MIN_COMPUTER_AVERAGE } from "./level";
import { cricketScorer } from "./cricket";
import { DOUBLES, doublesScorer } from "./doubles-practice";
import { replay, type Replay } from "./engine";
import { finishingOf, finishingScorer, TURNS_121 } from "./finishing";
import { scoringScorer } from "./scoring";
import { visitProblem } from "./visit";
import { x01Scorer } from "./x01";
import {
  DARTS_PER_TURN,
  GameError,
  MAX_LEGS,
  MAX_BOARDS,
  MAX_PLAYERS,
  MAX_START_SCORE,
  MIN_START_SCORE,
  MIN_PLAYERS,
  PRACTICE_ROUNDS,
  computerOf,
  dartsIn,
  isComputer,
  isEntered,
  type CheckoutConfig,
  type CheckoutsConfig,
  type CricketConfig,
  type Dart,
  type DoublesConfig,
  type EnteredVisit,
  type GameConfig,
  type GameLog,
  type PracticeConfig,
  type GameState,
  type LegWindow,
  type Turn,
  type TurnSummary,
  type ScoringConfig,
  type X01Config,
} from "./types";

function validateFinishes({ range, rounds, seed }: CheckoutConfig | CheckoutsConfig): void {
  if (!Object.hasOwn(CHECKOUT_RANGES, range))
    throw new GameError("invalid-config", "The finishes must be low, mid, high or all");
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_CHECKOUT_ROUNDS)
    throw new GameError("invalid-config", `Checkout practice has 1 to ${MAX_CHECKOUT_ROUNDS} finishes`);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new GameError("invalid-config", "The seed must be a whole number from 0 to 4294967295");
}

function validateDeals({ players, deals }: DoublesConfig): void {
  const isRight = (doubles: readonly string[]) =>
    doubles.length === PRACTICE_ROUNDS && doubles.every((d) => (DOUBLES as readonly string[]).includes(d));
  if (deals?.length !== players.length || !deals.every((d) => isRight(d.doubles)))
    throw new GameError("invalid-config", "Every player needs ten doubles");
}

const WITHOUT_SETTINGS: Record<Exclude<PracticeConfig["game"], "checkouts" | "doubles">, true> = {
  "121": true,
  "high-score": true,
  "halve-it": true,
  shanghai: true,
};

export function validateConfig(config: GameConfig): void {
  const { players } = config;
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new GameError("invalid-config", `A game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  if (players.some((p) => p.trim() === "")) throw new GameError("invalid-config", "Player names cannot be empty");
  const legs = config.legs ?? 1;
  if (!Number.isInteger(legs) || legs < 1 || legs > MAX_LEGS) {
    throw new GameError("invalid-config", `A match is first to 1 to ${MAX_LEGS} legs`);
  }
  if (config.kind === "bobs27" && legs !== 1) {
    throw new GameError("invalid-config", "Bob's 27 is a single leg");
  }
  if (config.kind === "checkout") {
    if (legs !== 1) throw new GameError("invalid-config", "Checkout practice is a single leg");
    validateFinishes(config);
  }
  if (config.kind === "practice") {
    if (legs !== 1) throw new GameError("invalid-config", "This practice game is a single leg");
    if (config.game === "checkouts") {
      validateFinishes(config);
      if (!Number.isInteger(config.turns) || config.turns < 1 || config.turns > TURNS_121)
        throw new GameError("invalid-config", `A finish gets 1 to ${TURNS_121} turns`);
    } else if (config.game === "doubles") validateDeals(config);
    else if (!Object.hasOwn(WITHOUT_SETTINGS, config.game))
      throw new GameError("invalid-config", "There is no such practice game");
  }
  if (
    config.kind === "x01" &&
    (!Number.isInteger(config.startScore) || config.startScore < MIN_START_SCORE || config.startScore > MAX_START_SCORE)
  ) {
    throw new GameError(
      "invalid-config",
      `Start score must be a whole number from ${MIN_START_SCORE} to ${MAX_START_SCORE}`,
    );
  }
  const computer = computerOf(config);
  const { boards } = config;
  if ("bull" in config && config.bull) {
    if (config.kind !== "x01" && config.kind !== "cricket")
      throw new GameError("invalid-config", "Only a match can start with a throw for the bull");
    if (players.length < 2) throw new GameError("invalid-config", "Throwing for the bull needs two players");
    if (computer) throw new GameError("invalid-config", "The computer can't throw for the bull yet");
    if (boards) throw new GameError("invalid-config", "Two homes can't throw for the bull yet");
  }
  if (boards) {
    if (boards.length !== players.length) throw new GameError("invalid-config", "Each player needs a board");
    if (boards.some((b) => !Number.isInteger(b) || b < 1 || b > MAX_BOARDS))
      throw new GameError("invalid-config", `A board is 1 to ${MAX_BOARDS}`);
    if (new Set(boards).size > 1 && ((config.kind !== "x01" && config.kind !== "cricket") || computer))
      throw new GameError("invalid-config", "Only people in X01 and Cricket can play at two boards");
  }
  if (computer) {
    const { player, average } = computer;
    if (players.length < 2) throw new GameError("invalid-config", "The computer needs somebody to play against");
    if (!Number.isInteger(player) || player < 0 || player >= players.length)
      throw new GameError("invalid-config", "The computer has to be one of the players");
    if (!Number.isInteger(average) || average < MIN_COMPUTER_AVERAGE || average > MAX_COMPUTER_AVERAGE)
      throw new GameError(
        "invalid-config",
        `The computer's average is a whole number from ${MIN_COMPUTER_AVERAGE} to ${MAX_COMPUTER_AVERAGE}`,
      );
  }
}

/** The same game with this player first. The others keep their order: after the last one comes the first one. */
export function startingWith(config: GameConfig, player: number): GameConfig {
  const turned = <T>(all: readonly T[]): T[] => [...all.slice(player), ...all.slice(0, player)];
  const players = turned(config.players);
  // Everyone stays at his own board.
  const next = config.boards ? { ...config, boards: turned(config.boards) } : config;
  if ((next.kind === "x01" || next.kind === "cricket") && next.computer) {
    const computer = (next.computer.player + players.length - player) % players.length;
    return { ...next, players, computer: { ...next.computer, player: computer } };
  }
  // Dealt again, with what everybody has thrown since.
  if (next.kind === "practice" && next.game === "doubles") return { ...next, players, deals: undefined };
  return { ...next, players };
}

/**
 * The same game again with the next player throwing first: everyone moves along one place. Checkout
 * practice deals new finishes (the next seed), so a rematch isn't a replay of the same numbers.
 */
export function rematchConfig(last: GameConfig): GameConfig {
  const config = startingWith(last, 1);
  if (config.kind !== "checkout" && !(config.kind === "practice" && config.game === "checkouts")) return config;
  return { ...config, seed: (Math.imul(config.seed, 1103515245) + 12345) >>> 0 };
}

export function newGame(config: GameConfig): GameLog {
  validateConfig(config);
  return { config, turns: [[]] };
}

// Logs and states are treated as immutable everywhere, so a state can be cached per log object.
// The normalised log a state carries maps to the same state, so chained calls replay only once.
const cache = new WeakMap<GameLog, GameState>();
const windowCache = new WeakMap<LegWindow, GameState>();

/** Derives the full game state from a log. Pure and cached per log object; never mutate logs or states. */
export function gameState(log: GameLog): GameState {
  const hit = cache.get(log);
  if (hit) return hit;
  const state = compute(log.config, log.turns, null);
  cache.set(log, state);
  cache.set(state.log, state);
  return state;
}

/**
 * Derives the state of a game from its current leg (see LegWindow): the same current leg, scores, legs
 * and match stats as gameState on the whole log, with \`turns\` holding only the current leg.
 */
export function windowState(window: LegWindow): GameState {
  const hit = windowCache.get(window);
  if (hit) return hit;
  const state = compute(window.config, window.turns, window);
  windowCache.set(window, state);
  return state;
}

function compute(config: GameConfig, turns: Turn[], window: LegWindow | null): GameState {
  const n = config.players.length;
  const legsToWin = config.legs ?? 1;
  const start = window ? { turn: window.firstTurn, leg: window.leg, legsWon: window.legsWon } : undefined;
  if (config.kind === "x01") {
    const r = replay(turns, n, legsToWin, () => x01Scorer(config), start);
    const x = r.bundle;
    const base = common(config, r, window);
    const last = r.turns[r.turns.length - 1]!;
    const checkout =
      base.finished || base.turnClosed ? null : x.checkoutFor(base.currentPlayer, DARTS_PER_TURN - dartsIn(last.raw));
    return { kind: "x01", ...base, remaining: x.remaining, opened: x.opened, checkout };
  }
  if (config.kind === "clock") {
    const r = replay(turns, n, legsToWin, () => clockScorer(config), start);
    return { kind: "clock", ...common(config, r, window), next: r.bundle.next };
  }
  if (config.kind === "bobs27") {
    const r = replay(turns, n, legsToWin, () => bobs27Scorer(config), start);
    const b = r.bundle;
    return { kind: "bobs27", ...common(config, r, window), scores: b.scores, rounds: b.rounds, out: b.out };
  }
  const finishing = finishingOf(config);
  if (finishing) {
    const r = replay(turns, n, legsToWin, () => finishingScorer(n, finishing), start);
    const { rounds, finish, left, turn, routeFor } = r.bundle;
    const base = common(config, r, window);
    const last = r.turns[r.turns.length - 1]!;
    const isOver = base.finished || base.turnClosed;
    return {
      kind: "checkout",
      ...base,
      ...{ game: finishing.game, total: finishing.total, turnsEach: finishing.turns, rounds, finish, turnAt: turn },
      made: rounds.map((all) => all.filter((r) => r.madeIn !== null).length),
      played: rounds.map((all) => all.length),
      scores: rounds.map((all) => finishing.score(all)),
      left: left[base.currentPlayer]!,
      route: isOver ? null : routeFor(base.currentPlayer, DARTS_PER_TURN - dartsIn(last.raw)),
    };
  }
  if (config.kind === "practice" && config.game === "doubles") {
    const deals = config.deals ?? [];
    const r = replay(turns, n, legsToWin, () => doublesScorer(deals), start);
    const { rounds } = r.bundle;
    const scores = rounds.map((all) => all.reduce((sum, { hits }) => sum + hits, 0));
    return { kind: "doubles", ...common(config, r, window), deals, rounds, scores };
  }
  if (config.kind === "practice" && Object.hasOwn(WITHOUT_SETTINGS, config.game)) {
    const game = config.game as ScoringConfig["game"];
    const r = replay(turns, n, legsToWin, () => scoringScorer(n, game), start);
    const { total, rounds, scores, shanghai } = r.bundle;
    return { kind: "scoring", ...common(config, r, window), game, total, rounds, scores, shanghai: shanghai.by };
  }
  // Also for a saved game that this version doesn't know (see GAME_NAMES): nobody sees its score.
  const r = replay(turns, n, legsToWin, () => cricketScorer(config as CricketConfig), start);
  return { kind: "cricket", ...common(config, r, window), marks: r.bundle.marks, points: r.bundle.points };
}

function common<B>(config: GameConfig, r: Replay<B>, window: LegWindow | null) {
  const n = config.players.length;
  const firstTurn = window?.firstTurn ?? 0;
  const turns: TurnSummary[] = r.turns.map((t, i) => ({
    turn: firstTurn + i,
    player: t.player,
    leg: t.leg,
    darts: t.darts,
    ...(t.entered && { entered: t.entered }),
    scored: t.scored,
    bust: t.bust,
    win: t.win,
    legWinner: t.legWinner,
    closed: t.closed,
    ...(t.goal !== undefined && { goal: t.goal }),
  }));
  const current = turns[turns.length - 1]!;
  const turnIndex = current.turn;
  const normalised: GameLog = { config, turns: r.turns.map((t) => t.raw) };
  return {
    log: normalised,
    turns,
    firstTurn,
    legStartTurn: r.legStartTurn,
    previousTurn: turns.length > 1 ? turns[turns.length - 2]! : (window?.previous ?? null),
    earlier: window?.earlier ?? null,
    turnIndex,
    currentPlayer: current.player,
    round: Math.floor((turnIndex - r.legStartTurn) / n) + 1,
    legsToWin: config.legs ?? 1,
    leg: r.leg,
    legsWon: r.legsWon,
    legWinner: current.legWinner,
    turnClosed: current.closed,
    finished: r.winner !== null,
    winner: r.winner,
  };
}
/**
 * Board positions are stored to 0.1 mm: finer than any camera or tap can place a dart, and it keeps logs
 * and state messages short. The segment is decided by the scorer from the exact point before it is sent,
 * so rounding never changes a score.
 */
export const roundPosition = (mm: number) => Math.round(mm * 10) / 10;

function cleanDart(d: Dart): Dart {
  const out: Dart = { segment: d.segment };
  if (d.x !== undefined && d.y !== undefined) {
    out.x = roundPosition(d.x);
    out.y = roundPosition(d.y);
  }
  return out;
}

/** Records a dart for the current player. */
export function throwDart(log: GameLog, dart: Dart): GameLog {
  const s = gameState(log);
  if (s.finished) throw new GameError("game-finished", "The game is over");
  if (s.turnClosed) throw new GameError("turn-closed", "This turn is complete; take the darts out first");
  const turns = [...s.log.turns];
  // An open turn is always a list of darts: an entered visit closes its turn.
  turns[turns.length - 1] = [...(turns[turns.length - 1] as Dart[]), cleanDart(dart)];
  return gameState({ config: log.config, turns }).log;
}

/**
 * Records the current player's whole visit as a total (X01 only), in a turn with no darts yet. The turn
 * is then complete, like after three darts: a takeout moves on. Refuses totals that cannot be what
 * happened (see visitProblem), including ones that would bust: those are entered as a bust.
 */
export function enterVisit(log: GameLog, visit: EnteredVisit): GameLog {
  const s = gameState(log);
  if (s.finished) throw new GameError("game-finished", "The game is over");
  if (s.turnClosed) throw new GameError("turn-closed", "This turn is complete; take the darts out first");
  if (s.kind !== "x01") throw new GameError("invalid-visit", "Totals can only be entered in X01 games");
  const turns = [...s.log.turns];
  if (dartsIn(turns[turns.length - 1]!) > 0) {
    throw new GameError("invalid-visit", "This visit already has darts; enter the rest dart by dart");
  }
  const config = s.log.config as X01Config;
  const p = s.currentPlayer;
  const problem = visitProblem({ remaining: s.remaining[p]!, opened: s.opened[p]!, config }, visit);
  if (problem) throw new GameError("invalid-visit", problem);
  turns[turns.length - 1] = visit.bust
    ? { total: 0, darts: visit.darts, bust: true }
    : { total: visit.total, darts: visit.darts };
  return gameState({ config: log.config, turns }).log;
}

/** Ends the current turn (darts taken out); unthrown darts count as misses. After a won leg, starts the next leg. */
export function takeout(log: GameLog): GameLog {
  const s = gameState(log);
  if (s.finished) throw new GameError("game-finished", "The game is over");
  const turns = [...s.log.turns];
  const last = turns[turns.length - 1]!;
  // The misses are written out, so an empty past turn is always one sat out (see Scorer).
  if (!s.turnClosed && Array.isArray(last)) {
    turns[turns.length - 1] = [
      ...last,
      ...Array.from({ length: DARTS_PER_TURN - last.length }, (): Dart => ({ segment: "MISS", auto: true })),
    ];
  }
  return gameState({ config: log.config, turns: [...turns, []] }).log;
}

/**
 * Replaces one dart anywhere in the game. Later darts that no longer count (after a new bust or win) are dropped. So are
 * the turns after a leg that is won now, or isn't any more: they were thrown in a leg that never was, and could become
 * another player's. And so are the darts from the first turn in which the player would be at another goal now (see Scorer).
 * dartsLostBy says beforehand how many go. The computer's darts can't be changed.
 */
export function correctDart(log: GameLog, turn: number, index: number, dart: Dart): GameLog {
  return corrected(gameState(log), turn, index, dart, (turns) => gameState({ config: log.config, turns })).log;
}

/**
 * Takes out something that was never a dart. In the turn that is on, the darts after it move up and there is room for one
 * more. An earlier turn is over, so there it becomes a miss. Not one of the computer.
 */
export function removeDart(log: GameLog, turn: number, index: number): GameLog {
  return removed(gameState(log), turn, index, (turns) => gameState({ config: log.config, turns })).log;
}

function removed(s: GameState, turn: number, index: number, play: (turns: Turn[]) => GameState): GameState {
  if (turn !== s.turnIndex) return corrected(s, turn, index, { segment: "MISS" }, play);
  const last = s.log.turns.at(-1)!;
  if (!Array.isArray(last) || index < 0 || index >= last.length) throw noSuchDart(turn, index);
  refuseComputers(s.turns.at(-1)!, s);
  return play([...s.log.turns.slice(0, -1), last.filter((_, i) => i !== index)]);
}

/** `s` can also be the state of a window; `turn` is global. `play` derives such a state from other turns. */
function corrected(
  s: GameState,
  turn: number,
  index: number,
  dart: Dart,
  play: (turns: Turn[]) => GameState,
): GameState {
  const at = turn - s.firstTurn;
  const t = s.log.turns[at];
  if (!t || !Array.isArray(t) || index < 0 || index >= t.length) throw noSuchDart(turn, index);
  refuseComputers(s.turns[at]!, s);
  const turns = [...s.log.turns];
  const fixed = [...t];
  fixed[index] = cleanDart(dart);
  turns[at] = fixed;
  const after = play(turns);
  // There can be more turns than before: ones that are sat out in Bob's 27.
  const isInAnotherLeg = (i: number) => after.turns[i]!.leg !== s.turns[i]!.leg;
  const moved = after.turns.findIndex(
    (a, i) =>
      i < s.turns.length && (isInAnotherLeg(i) || (a.goal !== s.turns[i]!.goal && s.turns[i]!.darts.length > 0)),
  );
  if (moved < 0) return after;
  const kept = turns.slice(0, moved);
  // In the same leg it is still that turn, and its player throws again.
  return play(isInAnotherLeg(moved) ? kept : [...kept, []]);
}

const refuseComputers = ({ player }: TurnSummary, { log }: GameState) => {
  if (isComputer(log.config, player)) throw new GameError("no-such-dart", "The computer's darts can't be changed");
};

const noSuchDart = (turn: number, index: number) =>
  new GameError("no-such-dart", `No dart ${index + 1} in turn ${turn + 1}`);

/** Darts that somebody threw, so without the misses that a takeout filled in. */
const thrownIn = (turns: readonly TurnSummary[]) =>
  turns.reduce((n, t) => n + (t.entered?.darts ?? t.darts.filter((d) => !d.auto).length), 0);

/**
 * How many darts thrown after this one a correction takes away (see correctDart), and what that does to the leg: it is
 * won with it, or not won any more ("back"). "goal": somebody would have been at something else (see Scorer). "made": it
 * finishes a number in practice. Null when they go because of a bust. `winner`: who wins with it. In Cricket
 * that can be another player, in a later turn. `dart` is null when it is taken out (see removeDart); that one itself isn't a dart that is lost. For a page, so from the current leg: `turn` is one of that leg, or the one before it, which won the last leg. Whether that one still wins is only known in
 * X01. In another game any other segment there counts as the most that it can take away.
 */
export function dartsLostBy(
  window: LegWindow,
  turn: number,
  index: number,
  to: Dart | null,
): { darts: number; leg: "won" | "back" | "goal" | "made" | null; winner: number | null } {
  const s = windowState(window);
  const { previous, config } = window;
  const isTakenOut = to === null && turn === s.turnIndex;
  const dart: Dart = to ?? { segment: "MISS" };
  if (turn !== previous?.turn) {
    const after = inThisLeg(window, turn, index, to);
    const wasFilledIn = s.turns[turn - s.firstTurn]!.darts[index]!.auto ? 1 : 0;
    const darts = thrownIn(s.turns) + wasFilledIn - thrownIn(after.turns) - (isTakenOut ? 1 : 0);
    // Somebody can have won it already, later on. Then this is only about the visit itself.
    const isWonByIt =
      after.legWinner !== null &&
      (after.turns[turn - s.firstTurn]!.win || after.turnIndex !== s.turnIndex || s.legWinner === null);
    if (isWonByIt) return { darts, leg: "won", winner: after.legWinner };
    if (after.legWinner === null && s.legWinner !== null) return { darts, leg: "back", winner: null };
    const isElsewhere = after.turns.at(-1)!.goal !== s.turns[after.turns.length - 1]?.goal;
    const isMade = madeFinish(after, after.turns[turn - s.firstTurn]!);
    return { darts, leg: isElsewhere ? "goal" : isMade ? "made" : null, winner: null };
  }
  const was = previous.darts[index];
  if (!was) throw noSuchDart(turn, index);
  refuseComputers(previous, s);
  const later = previous.darts.length - 1 - index;
  if (config.kind !== "x01") {
    return dart.segment === was.segment
      ? { darts: 0, leg: "won", winner: previous.player }
      : { darts: later + thrownIn(s.turns), leg: "back", winner: null };
  }
  const visit = lastVisitWith(previous, config, index, dart);
  const inVisit = previous.darts.length - visit.darts.length;
  return visit.win
    ? { darts: inVisit, leg: "won", winner: previous.player }
    : { darts: inVisit + thrownIn(s.turns), leg: "back", winner: null };
}

function inThisLeg(window: LegWindow, turn: number, index: number, to: Dart | null): GameState {
  const s = windowState(window);
  const play = (turns: Turn[]) => windowState({ ...window, turns });
  return to ? corrected(s, turn, index, to, play) : removed(s, turn, index, play);
}

/** In practice with finishes: whether the last dart of this visit made the number, which ends the visit. */
export const madeFinish = ({ kind }: GameState, { darts }: Pick<TurnSummary, "darts">): boolean =>
  kind === "checkout" && darts.at(-1)?.marks === 1;

/** The visit that won the last leg, with another dart in it. */
function lastVisitWith(previous: TurnSummary, config: X01Config, index: number, dart: Dart) {
  const startScore = previous.darts[0]!.remainingBefore!;
  // Whoever has scored is in, also with double in.
  const inMode = startScore < config.startScore ? "straight" : config.inMode;
  const darts = previous.darts.map((d, i) => (i === index ? dart : d));
  return replay([darts], 1, 1, () => x01Scorer({ ...config, players: ["one"], startScore, inMode })).turns[0]!;
}

/**
 * What a visit will be after a correction, or with null as the dart after that one is taken out. From what a page has: see
 * dartsLostBy, also for what it can't know. Then `win` is null. `made`: see madeFinish.
 */
export function visitAfter(
  window: LegWindow,
  turn: number,
  index: number,
  to: Dart | null,
): { darts: readonly Dart[]; bust: boolean; win: boolean | null; made: boolean } {
  const { previous, config } = window;
  if (turn !== previous?.turn) {
    const after = inThisLeg(window, turn, index, to);
    const visit = after.turns[turn - window.firstTurn]!;
    return { darts: visit.darts, bust: visit.bust, win: visit.win, made: madeFinish(after, visit) };
  }
  if (!previous.darts[index]) throw noSuchDart(turn, index);
  const dart: Dart = to ?? { segment: "MISS" };
  if (config.kind !== "x01")
    return {
      darts: previous.darts.map((d, i) => (i === index ? dart : d)).slice(0, index + 1),
      bust: false,
      win: null,
      made: false,
    };
  const { darts, bust, win } = lastVisitWith(previous, config, index, dart);
  return { darts, bust, win, made: false };
}
/** A turn closed without darts or an entered visit: one a player sat out. */
const satOut = (t: TurnSummary) => t.closed && t.darts.length === 0 && !t.entered;

/**
 * A finished game whose top score is shared (Bob's 27, practice with finishes or points): who shares it, and the score
 * (checkouts made, the highest finish, or the points). Null otherwise, also after a Shanghai: that wins whatever the scores.
 */
export function gameTie(s: GameState): { players: number[]; score: number } | null {
  if ((s.kind !== "bobs27" && s.kind !== "checkout" && s.kind !== "scoring") || !s.finished) return null;
  if (s.kind === "scoring" && s.shanghai !== null) return null;
  const { scores } = s;
  const score = Math.max(...scores);
  const players = scores.flatMap((v, i) => (v === score ? [i] : []));
  return players.length > 1 ? { players, score } : null;
}

/**
 * Removes the last dart or entered visit, or undoes the last takeout (including the misses it filled in). The turns of
 * the computer aren't anybody's to take back dart by dart: this goes back past them, to the last turn of a person.
 */
export function undo(log: GameLog): GameLog {
  const s = gameState(log);
  const last = s.log.turns.length - 1;
  const current = s.log.turns[last]!;
  const played = (i: number) => !satOut(s.turns[i]!) && !isComputer(s.log.config, s.turns[i]!.player);
  const back = (turns: Turn[]) => gameState({ config: log.config, turns }).log;
  if (dartsIn(current) > 0 && played(last)) {
    return back([...s.log.turns.slice(0, last), isEntered(current) ? [] : current.slice(0, -1)]);
  }
  // A turn sat out (Bob's 27) would start the next one again by itself, and the computer would throw again.
  let i = last - 1;
  while (i >= 0 && !played(i)) i--;
  const previous = s.log.turns[i];
  if (!previous) throw new GameError("nothing-to-undo", "Nothing to undo");
  if (isEntered(previous)) return back(s.log.turns.slice(0, i + 1));
  let end = previous.length;
  while (end > 0 && previous[end - 1]!.auto) end--;
  return back([...s.log.turns.slice(0, i), previous.slice(0, end)]);
}
