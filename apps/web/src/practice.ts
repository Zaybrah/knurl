import {
  BOBS27_ROUNDS,
  CLOCK_TARGETS,
  bobs27Target,
  playerStats,
  type Bobs27State,
  type ClockState,
  type GameState,
} from "@knurl/rules";

/** Practice games: Around the Clock and Bob's 27. */
export type PracticeState = ClockState | Bobs27State;
export const isPractice = (g: GameState): g is PracticeState => g.kind === "clock" || g.kind === "bobs27";

/** What a player aims at now ("7", "D7", "T7", "Bull", "Double bull"), or null when they're done or out. */
export function aimFor(game: PracticeState, p: number): string | null {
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

/** The number shown big for a player: targets done (Around the Clock) or the score (Bob's 27). */
export const practiceValue = (game: PracticeState, p: number) =>
  game.kind === "clock" ? game.next[p]! : game.scores[p]!;

/** "Ann, 6 of 21 done", "Ann, 33 points". */
export function practiceLabel(game: PracticeState, p: number): string {
  const name = game.log.config.players[p];
  return game.kind === "clock"
    ? `${name}, ${game.next[p]} of ${CLOCK_TARGETS.length} done`
    : `${name}, ${game.scores[p]} points`;
}

/** Under the big number: "of 21" or "Round 5 of 21", "Out", "Done". */
export function practiceNote(game: PracticeState, p: number): string {
  if (game.kind === "clock") return `of ${CLOCK_TARGETS.length}`;
  if (game.out[p]) return "Out";
  if (game.rounds[p]! >= BOBS27_ROUNDS) return "Done";
  return `Round ${game.rounds[p]! + 1} of ${BOBS27_ROUNDS}`;
}

/** True when it's a Bob's 27 player's turn but they're out: the turn is closed, nothing to throw. */
export const isOutTurn = (game: GameState) =>
  game.kind === "bobs27" && !game.finished && game.out[game.currentPlayer] === true;

/** The headline when a practice game ends: "Ann scored 497", "Ann wins with 120", "Ann went round in 42 darts". */
export function practiceResult(game: PracticeState): string {
  const players = game.log.config.players;
  const w = game.winner!;
  if (game.kind === "bobs27") {
    return players.length === 1
      ? `${players[w]} scored ${game.scores[w]}`
      : `${players[w]} wins with ${game.scores[w]}`;
  }
  const darts = playerStats(game)[w]!.darts;
  return players.length === 1 ? `${players[w]} went round in ${darts} darts` : `${players[w]} wins`;
}
