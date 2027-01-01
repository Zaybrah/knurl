import {
  BOBS27_ROUNDS,
  CLOCK_TARGETS,
  bobs27Target,
  gameTie,
  hasWinner,
  playerStats,
  type Bobs27State,
  type CheckoutState,
  type ClockState,
  type DoublesState,
  type GameState,
} from "@knurl/rules";
import { joinNames } from "./format";
import { doubleName } from "./progress";

/** Everything but X01 and Cricket. In the state, 121 is the same kind as checkout practice. */
export type PracticeState = ClockState | Bobs27State | CheckoutState | DoublesState;
export const isPractice = (g: GameState): g is PracticeState => g.kind !== "x01" && g.kind !== "cricket";

/** The darts of all rounds so far, and how many hit. */
export const doublesSoFar = (game: DoublesState, p: number) => ({
  darts: game.rounds[p]!.reduce((n, r) => n + r.darts, 0),
  hits: game.scores[p]!,
});

/**
 * What a player aims at now ("7", "D7", "T7", "Bull", "Double bull"; for practice with finishes the thrower's
 * route, "T20 D10"), or null when they're done or out.
 */
export function aimFor(game: PracticeState, p: number): string | null {
  if (game.kind === "checkout") return p === game.currentPlayer && game.route ? game.route.join(" ") : null;
  if (game.kind === "doubles") {
    const round = p === game.currentPlayer ? game.rounds[p]!.at(-1) : undefined;
    return round ? doubleName(round.double) : null;
  }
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

/** With nothing finished yet. */
const NONE = { checkouts: 0, "121": "–" };

/**
 * What is shown big for a player: Around the Clock's target ("3", "D7", "Bull"), the thing to throw at,
 * or the Bob's 27 score, the thing that changes (its target has the Aim box).
 */
export function practiceValue(game: PracticeState, p: number): number | string {
  if (game.kind === "bobs27") return game.scores[p]!;
  // Finishes: what the thrower has left; of everyone else how many they made, or in 121 the highest.
  if (game.kind === "checkout") return p === game.currentPlayer ? game.left : game.scores[p]! || NONE[game.game];
  const aim = aimFor(game, p);
  if (game.kind === "doubles") return aim ?? game.scores[p]!;
  return aim === null ? "Done" : aim === "Double bull" ? "Bull" : aim;
}

/** Around the Clock progress: "6 of 21 hit". */
export const clockProgress = (game: ClockState, p: number) => `${game.next[p]} of ${CLOCK_TARGETS.length} hit`;

/** "Ann, aim at 7, 6 of 21 hit", "Ann, 33 points". */
export function practiceLabel(game: PracticeState, p: number): string {
  const name = game.log.config.players[p];
  if (game.kind === "bobs27") return `${name}, ${game.scores[p]} points`;
  if (game.kind === "checkout") {
    const best = game.scores[p] ? `highest finish ${game.scores[p]}` : "no finish yet";
    const so = game.game === "121" ? best : `${game.made[p]} checked out`;
    return p === game.currentPlayer ? `${name}, ${game.left} to finish, ${so}` : `${name}, ${so}`;
  }
  const aim = aimFor(game, p);
  if (game.kind === "doubles") {
    const { darts, hits } = doublesSoFar(game, p);
    return `${name}, ${aim ? `aim at ${aim}, ` : ""}${hits} of ${darts} darts hit`;
  }
  return `${name}, ${aim ? `aim at ${aim}, ` : ""}${clockProgress(game, p)}`;
}

/** The line of who is up in a game of finishes. */
function finishNote(game: CheckoutState, p: number, short: boolean): string {
  const turn = game.turnAt[p]!;
  const isMade = game.left === 0;
  const isOver = game.turnClosed && (isMade || turn >= game.turnsEach);
  const number = game.finish[p];
  // A number that is over has already been counted.
  const nth = `${game.played[p]! + (isOver ? 0 : 1)} of ${game.total}`;
  const turns = game.turnsEach > 1 ? [`turn ${turn} of ${game.turnsEach}`] : [];
  if (game.game === "checkouts") {
    const made = `${game.made[p]} ${short ? "out" : "checked out"}`;
    return [short ? nth : `Finish ${nth}`, ...turns, made].join(" · ");
  }
  if (isOver) {
    const next = game.played[p]! < game.total ? [`${number! + (isMade ? 1 : -1)} next`] : [];
    return [`${isMade ? "Made" : "Missed"} ${number}`, ...next].join(" · ");
  }
  const best = game.scores[p] ? [`${short ? "best" : "highest"} ${game.scores[p]}`] : [];
  return [short ? number : `Finishing ${number}`, ...turns, short ? nth : `number ${nth}`, ...best].join(" · ");
}

/** What this player had thrown at the double of this round before the game, when it was chosen for that. */
function before(game: DoublesState, p: number): { darts: number; hits: number } | undefined {
  const double = game.rounds[p]!.at(-1)?.double;
  return game.deals[p]!.weakest.find((w) => w.double === double);
}

/** Weakest doubles: why this one. "Probably", because few darts prove little. */
export function whyThisDouble(game: DoublesState, p: number): string {
  const was = before(game, p);
  if (was) return `Probably one of your weakest: ${was.hits} of ${was.darts} hit before this game`;
  return game.deals[p]!.weakest.length > 0
    ? "One of the other doubles, at random"
    : "At random, until Knurl knows your doubles better";
}

/** The one line on a remote, where the TV can have two. */
export function remoteNote(game: PracticeState, p: number, short = false): string {
  if (game.kind !== "doubles") return practiceNote(game, p, short);
  const was = before(game, p);
  const why = was ? `before: ${was.hits} of ${was.darts}` : "at random";
  return `${game.rounds[p]!.length} of ${game.deals[p]!.doubles.length} · ${game.scores[p]} hit · ${why}`;
}

/** Under the big value (`short` for compact headers: "3 of 10 · 2 out"): "6 of 21 hit" ("Double bull, 20 of 21 hit"), or "Round 5 of 21", "Out", "Done". */
export function practiceNote(game: PracticeState, p: number, short = false): string {
  if (game.kind === "clock")
    return aimFor(game, p) === "Double bull" ? `Double bull, ${clockProgress(game, p)}` : clockProgress(game, p);
  if (game.kind === "checkout") {
    if (p === game.currentPlayer) return finishNote(game, p, short);
    // Others: next to their checkouts (the big number), how many finishes they have had.
    if (game.game === "checkouts") return `of ${game.played[p]} so far`;
    return game.finish[p] === null ? "Done" : `Now ${game.finish[p]} · ${game.played[p]! + 1} of ${game.total}`;
  }
  if (game.kind === "doubles")
    return p === game.currentPlayer
      ? `Round ${game.rounds[p]!.length} of ${game.deals[p]!.doubles.length} · ${game.scores[p]} hit`
      : `of ${doublesSoFar(game, p).darts} darts`;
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
 * "wins with 120", "went round in 42 darts", "checked out 6 of 10", "highest finish 122", or "Ann and Bob" +
 * "tie on 85". Nobody wins weakest doubles: "Weakest doubles" + "10 rounds done".
 */
export function gameResult(game: GameState, legs = false): { who: string; what: string } {
  const players = game.log.config.players;
  const w = game.winner!;
  if (game.kind === "doubles") {
    if (!hasWinner(game.log.config)) return { who: "Weakest doubles", what: `${game.rounds[0]!.length} rounds done` };
    const { darts, hits } = doublesSoFar(game, 0);
    return { who: players[0]!, what: `hit ${hits} of ${darts}` };
  }
  if (game.kind === "checkout" && game.game === "121" && game.scores[w] === 0)
    return { who: joinNames(players), what: "made no finish" };
  if (isPractice(game) && game.legsToWin <= 1) {
    const tie = gameTie(game);
    if (tie) return { who: joinNames(tie.players.map((p) => players[p]!)), what: `tie on ${tie.score}` };
    const solo = players.length === 1;
    if (game.kind === "checkout" && game.game === "121")
      return { who: players[w]!, what: solo ? `highest finish ${game.scores[w]}` : `wins with ${game.scores[w]}` };
    if (game.kind === "checkout") {
      const of = `${game.made[w]} of ${game.total}`;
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
