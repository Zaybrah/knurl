import {
  BOBS27_ROUNDS,
  CLOCK_TARGETS,
  bobs27Target,
  gameTie,
  hasWinner,
  playerStats,
  roundTarget,
  type Bobs27State,
  type CheckoutState,
  type ClockState,
  type DoublesState,
  type GameState,
  type ScoringState,
} from "@knurl/rules";
import { joinNames, oneDecimal } from "./format";
import { doubleName } from "./progress";

/** Everything but X01 and Cricket. In the state, 121 is the same kind as checkout practice. */
export type PracticeState = ClockState | Bobs27State | CheckoutState | DoublesState | ScoringState;
export const isPractice = (g: GameState): g is PracticeState => g.kind !== "x01" && g.kind !== "cricket";

const TARGETS = { double: "D", treble: "T" } as const;
/** What a round in halve it or Shanghai is at, in short ("15", "D", "T", "Bull"). Null in high score. */
export function targetName(game: ScoringState, round: number): string | null {
  const target = roundTarget(game.game, round);
  if (target === null) return null;
  return typeof target === "string" ? TARGETS[target] : target === 25 ? "Bull" : String(target);
}
/** The same in words: "any double". */
export function targetSaid(game: ScoringState, round: number): string | null {
  const target = roundTarget(game.game, round);
  return typeof target === "string" ? `any ${target}` : targetName(game, round);
}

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
  if (game.kind === "scoring") return p === game.currentPlayer ? targetName(game, game.rounds[p]!.length - 1) : null;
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
  if (game.kind === "doubles" || game.kind === "scoring") return aim ?? game.scores[p]!;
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
  if (game.kind === "scoring") {
    const at = aim === null ? "" : `aim at ${targetSaid(game, game.rounds[p]!.length - 1)}, `;
    return `${name}, ${at}${game.scores[p]} points`;
  }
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

/** High score at the end: the average for three darts, the best turn, and how many of 100 or more. */
export function turnsOf(game: ScoringState, p: number): { average: number; best: number; tons: number } {
  const turns = game.rounds[p]!.map((r) => r.points);
  return {
    average: turns.reduce((sum, v) => sum + v, 0) / turns.length,
    best: Math.max(...turns),
    tons: turns.filter((v) => v >= 100).length,
  };
}

/** With the large value in halve it and Shanghai: the score. In high score, where that is large: this turn, once it has a dart. */
export function scoreBox(game: ScoringState, p: number): { label: string; value: number | null } {
  if (game.game !== "high-score") return { label: "Score", value: game.scores[p]! };
  const turn = game.rounds[p]!.at(-1);
  return { label: "This turn", value: turn && turn.darts > 0 ? turn.points : null };
}

/** "Shanghai: double and treble left", while the darts that are left can still do that, after a first hit. */
function shanghaiLeft(game: ScoringState, p: number): string | null {
  const round = game.rounds[p]!.at(-1)!;
  const left = ["single", "double", "treble"].filter((_, i) => !round.rings.includes(i + 1));
  const isPossible = left.length === 3 - round.darts;
  return game.game === "shanghai" && round.darts > 0 && isPossible && left.length > 0
    ? `Shanghai: ${joinNames(left)} left`
    : null;
}

/** The line of who is up in high score, halve it and Shanghai: on a TV, or the only one on a remote. */
function scoringNote(game: ScoringState, p: number, onRemote: boolean): string {
  const all = game.rounds[p]!;
  const round = all.at(-1)!;
  const nth = `${all.length} of ${game.total}`;
  if (game.game === "high-score") {
    const turns = all.slice(0, -1).map((r) => r.points);
    const first = onRemote ? nth : `Turn ${nth}`;
    if (turns.length === 0) return first;
    const average = oneDecimal(turns.reduce((sum, v) => sum + v, 0) / turns.length);
    return `${first} · average ${average} · ${onRemote ? "best" : "best turn"} ${Math.max(...turns)}`;
  }
  if (game.game === "shanghai") {
    const points = round.points > 0 ? [`+${round.points}`] : [];
    if (!onRemote) return [`Round ${nth}`, ...points.map((v) => `${v} this round`)].join(" · ");
    const left = shanghaiLeft(game, p);
    return [nth, ...(left ? [left] : points)].join(" · ");
  }
  const said = targetSaid(game, all.length - 1)!;
  const words = said.startsWith("any") ? [said] : [];
  if (!onRemote) return [`Round ${nth}`, ...words].join(" · ");
  if (round.points > 0) return [nth, ...words, `+${round.points}`].join(" · ");
  const half = Math.ceil(round.before / 2);
  return `${nth} · ${round.halved ? `${round.before} became ${half}` : `nothing yet: ${round.before} becomes ${half}`}`;
}

/** The second line on a TV in halve it and Shanghai. */
function roundSoFar(game: ScoringState, p: number): string | null {
  if (game.game !== "halve-it") return shanghaiLeft(game, p);
  const { before, points, halved } = game.rounds[p]!.at(-1)!;
  if (points > 0) return `+${points} this round`;
  const half = Math.ceil(before / 2);
  return halved ? `${before} became ${half}` : `Nothing hit yet: ${before} becomes ${half}`;
}

/** Of somebody else in the rail: how their last round went. */
function lastRound(game: ScoringState, p: number): string {
  const last = game.rounds[p]!.at(-1);
  if (game.game === "high-score") return `${game.rounds[p]!.length} of ${game.total} turns`;
  if (!last) return game.game === "halve-it" ? `Starts with ${game.scores[p]}` : "";
  return last.halved ? "Last round halved" : `Last round ${last.points > 0 ? "+" : ""}${last.points}`;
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

/** The second line on a TV, if there is one. */
export function secondLine(game: PracticeState, p: number): { text: string; isInk: boolean } | null {
  if (game.kind === "doubles") return { text: whyThisDouble(game, p), isInk: false };
  const text = game.kind === "scoring" ? roundSoFar(game, p) : null;
  return text === null ? null : { text, isInk: true };
}

/** The one line on a remote, where the TV can have two. */
export function remoteNote(game: PracticeState, p: number, short = false): string {
  if (game.kind === "scoring") return scoringNote(game, p, true);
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
  if (game.kind === "scoring") return p === game.currentPlayer ? scoringNote(game, p, false) : lastRound(game, p);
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
  if (game.kind === "scoring" && game.shanghai !== null) {
    const how = `Shanghai in round ${game.rounds[game.shanghai]!.length}`;
    return { who: players[game.shanghai]!, what: players.length === 1 ? how : `wins with ${how}` };
  }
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
    if (game.kind === "bobs27" || game.kind === "scoring")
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
