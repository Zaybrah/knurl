import {
  BOBS27_ROUNDS,
  CLOCK_TARGETS,
  bobs27Target,
  gameTie,
  playerStats,
  type Bobs27State,
  type CheckoutState,
  type ClockState,
  type GameState,
} from "@knurl/rules";
import { joinNames } from "./format";

/** Practice games: Around the Clock, Bob's 27 and checkout practice. */
export type PracticeState = ClockState | Bobs27State | CheckoutState;
export const isPractice = (g: GameState): g is PracticeState =>
  g.kind === "clock" || g.kind === "bobs27" || g.kind === "checkout";

/**
 * What a player aims at now ("7", "D7", "T7", "Bull", "Double bull"; for checkout practice the thrower's
 * route, "T20 D10"), or null when they're done or out.
 */
export function aimFor(game: PracticeState, p: number): string | null {
  if (game.kind === "checkout") return p === game.currentPlayer && game.route ? game.route.join(" ") : null;
  if (game.kind === "clock") {
    const target = CLOCK_TARGETS[game.next[p]!];
    if (target === undefined) return null;
    const { mode } = game.log.config as { mode: "any" | "doubles" | "trebles" };
    if (target === 25) return mode === "any" ? "Bull" : "Double bull";
    return mode === "any" ? String(target) : `${mode === "doubles" ? "D" : "T"}${target}`;
  }
  if (game.out[p] || game.rounds[p]! >= BOBS27_ROUNDS) return null;
  const { segment } = bobs27Target(game.rounds[p]!);
  return segment === "DB" ? "Double bull" : segment;
}

/**
 * What is shown big for a player: Around the Clock's target ("3", "D7", "Bull"), the thing to throw at,
 * or the Bob's 27 score, the thing that changes (its target has the Aim box).
 */
export function practiceValue(game: PracticeState, p: number): number | string {
  if (game.kind === "bobs27") return game.scores[p]!;
  // Checkout practice: the thrower's finish (what the visit has left); everyone else's checkouts.
  if (game.kind === "checkout") return p === game.currentPlayer ? game.left : game.made[p]!;
  const aim = aimFor(game, p);
  return aim === null ? "Done" : aim === "Double bull" ? "Bull" : aim;
}

/** Around the Clock progress: "6 of 21 hit". */
export const clockProgress = (game: ClockState, p: number) => `${game.next[p]} of ${CLOCK_TARGETS.length} hit`;

/** "Ann, aim at 7, 6 of 21 hit", "Ann, 33 points". */
export function practiceLabel(game: PracticeState, p: number): string {
  const name = game.log.config.players[p];
  if (game.kind === "bobs27") return `${name}, ${game.scores[p]} points`;
  if (game.kind === "checkout")
    return p === game.currentPlayer
      ? `${name}, ${game.left} to finish, ${game.made[p]} checked out`
      : `${name}, ${game.made[p]} checked out`;
  const aim = aimFor(game, p);
  return `${name}, ${aim ? `aim at ${aim}, ` : ""}${clockProgress(game, p)}`;
}

/** Under the big value (`short` for compact headers: "3 of 10 · 2 out"): "6 of 21 hit" ("Double bull, 20 of 21 hit"), or "Round 5 of 21", "Out", "Done". */
export function practiceNote(game: PracticeState, p: number, short = false): string {
  if (game.kind === "clock")
    return aimFor(game, p) === "Double bull" ? `Double bull, ${clockProgress(game, p)}` : clockProgress(game, p);
  if (game.kind === "checkout") {
    const rounds = game.targets.length;
    const made = short ? `${game.made[p]} out` : `${game.made[p]} checked out`;
    // Others: next to their checkouts (the big number), how many finishes they have had.
    if (p !== game.currentPlayer) return `of ${game.played[p]} so far`;
    if (game.played[p]! >= rounds && !game.turnClosed) return `Done · ${made}`;
    // The visit just ended has already been counted as had.
    const n = game.turnClosed ? game.played[p]! : game.played[p]! + 1;
    return short ? `${n} of ${rounds} · ${made}` : `Finish ${n} of ${rounds} · ${made}`;
  }
  if (game.out[p]) return "Out";
  if (game.rounds[p]! >= BOBS27_ROUNDS) return "Done";
  return `Round ${game.rounds[p]! + 1} of ${BOBS27_ROUNDS}`;
}

/** In a compact row of the TV, where the text has one line: "DB" with "20 of 21 hit", and Bob's 27's next target. */
export function practiceRow(game: PracticeState, p: number): { value: number | string; note: string } {
  const aim = aimFor(game, p);
  if (game.kind === "clock" && aim === "Double bull") return { value: "DB", note: clockProgress(game, p) };
  return {
    value: practiceValue(game, p),
    note: game.kind === "bobs27" && aim ? `Next: ${aim}` : practiceNote(game, p),
  };
}

/**
 * A finished game's result in two parts: who (the winner, or the players who tie) and what happened.
 * "Ann" + "wins" ("wins, 3 legs to 1" with `legs` in a match), and for practice: "scored 497",
 * "wins with 120", "went round in 42 darts", "checked out 6 of 10", or "Ann and Bob" + "tie on 85".
 */
export function gameResult(game: GameState, legs = false): { who: string; what: string } {
  const players = game.log.config.players;
  const w = game.winner!;
  if (isPractice(game) && game.legsToWin <= 1) {
    const tie = gameTie(game);
    if (tie) return { who: joinNames(tie.players.map((p) => players[p]!)), what: `tie on ${tie.score}` };
    const solo = players.length === 1;
    if (game.kind === "checkout") {
      const of = `${game.made[w]} of ${game.targets.length}`;
      return { who: players[w]!, what: solo ? `checked out ${of}` : `wins with ${of}` };
    }
    if (game.kind === "bobs27")
      return { who: players[w]!, what: solo ? `scored ${game.scores[w]}` : `wins with ${game.scores[w]}` };
    if (solo) return { who: players[w]!, what: `went round in ${playerStats(game)[w]!.darts} darts` };
  }
  if (!legs || game.legsToWin <= 1) return { who: players[w]!, what: "wins" };
  const won = game.legsWon[w]!;
  const best = Math.max(0, ...game.legsWon.filter((_, i) => i !== w));
  return { who: players[w]!, what: `wins, ${won} ${won === 1 ? "leg" : "legs"} to ${best}` };
}

/** The headline as one sentence: "Ann scored 497", "Ann and Bob tie on 85". */
export function practiceResult(game: PracticeState): string {
  const { who, what } = gameResult(game);
  return `${who} ${what}`;
}
