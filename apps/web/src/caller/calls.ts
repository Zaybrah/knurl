import type { GameState, TurnSummary } from "@knurl/rules";
import type { Phrasebook } from "./phrasebook";

/** The highest finish in X01: T20 T20 DB. */
const MAX_FINISH = 170;

/** The last visit that is over, wherever the state holds it. */
function lastClosed(game: GameState): TurnSummary | undefined {
  for (let i = game.turns.length - 1; i >= 0; i--) if (game.turns[i]!.closed) return game.turns[i];
  return game.previousTurn?.closed ? game.previousTurn : undefined;
}

/** What a visit looked like when it was called: a corrected or redone visit is called again. */
const signature = (t: TurnSummary) =>
  `${t.turn}:${t.entered ? `=${t.entered.total}/${t.entered.darts}` : t.darts.map((d) => d.segment).join(",")}:${t.scored}:${t.bust}:${t.win}`;

/**
 * What the caller says when one state of a game follows another: the visit that just ended (its score,
 * "no score", or "game shot"), then, with `finishes`, what the next player requires when they start a
 * visit on a finish. Nothing for a first sight of a game, and nothing when the state did not move on.
 */
export function callsFor(prev: GameState | null, next: GameState, finishes: boolean, book: Phrasebook): string[] {
  if (!prev) return [];
  const out: string[] = [];
  const ended = lastClosed(next);
  const before = lastClosed(prev);
  if (
    ended &&
    (!before || ended.turn > before.turn || (ended.turn === before.turn && signature(ended) !== signature(before)))
  ) {
    // Practice games have no calls: they're played alone, and "game shot" or a score would mean nothing there.
    if (next.kind === "clock" || next.kind === "bobs27" || next.kind === "checkout") return [];
    if (ended.win) out.push(next.finished && next.legsToWin > 1 ? book.gameShotAndMatch() : book.gameShot());
    else if (next.kind === "x01") out.push(ended.bust ? book.bust() : book.visit(ended.scored));
    else out.push(book.marks(ended.darts.reduce((sum, d) => sum + d.marks, 0)));
  }
  const current = next.turns[next.turns.length - 1]!;
  const newVisit = next.turnIndex !== prev.turnIndex && current.darts.length === 0 && !next.turnClosed;
  if (finishes && newVisit && next.kind === "x01" && next.checkout && !next.finished) {
    const left = next.remaining[next.currentPlayer]!;
    if (left <= MAX_FINISH) out.push(book.require(next.log.config.players[next.currentPlayer]!, left));
  }
  return out;
}
