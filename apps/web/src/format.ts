import type { DartSlot, VisitTotal } from "@knurl/ui";
import type { GameConfig, GameState, TurnSummary } from "@knurl/rules";

/** "501 · Double out · First to 3 legs", "Cricket · Cut-throat". */
export function gameLabel(config: GameConfig): string {
  const legs = (config.legs ?? 1) > 1 ? ` · First to ${config.legs} legs` : "";
  if (config.kind === "cricket") return (config.mode === "cutthroat" ? "Cricket · Cut-throat" : "Cricket") + legs;
  const out = { double: "Double out", master: "Master out", straight: "Straight out" }[config.outMode];
  return `${config.startScore} · ${out}${config.inMode === "double" ? " · Double in" : ""}${legs}`;
}

/** A turn's darts as @knurl/ui dart slots; `compact` keeps notes short for narrow rows. */
export function slotsFor(
  turn: TurnSummary | undefined,
  kind: GameConfig["kind"],
  compact = false,
): (DartSlot | undefined)[] {
  if (!turn) return [];
  return turn.darts.map((d, i) => {
    const slot: DartSlot = { segment: d.segment, points: kind === "x01" ? d.points : d.marks };
    if (kind === "cricket")
      slot.note = compact
        ? `×${d.marks}`
        : d.points > 0
          ? `${d.points} pts`
          : `${d.marks} ${d.marks === 1 ? "mark" : "marks"}`;
    if (turn.bust && i === turn.darts.length - 1) slot.bust = true;
    return slot;
  });
}

/** A visit entered as its total, for DartSlots' `total`; undefined for darts. */
export function visitTotal(turn: TurnSummary | undefined): VisitTotal | undefined {
  const e = turn?.entered;
  if (!e) return undefined;
  // A replay can turn an entered visit into a bust after a correction, so the turn decides.
  return { points: e.total, darts: e.darts, ...(turn.bust && { bust: true }) };
}

/** Score shown for a player: remaining (X01) or points (Cricket). */
export function scoreOf(game: GameState, player: number): number {
  return game.kind === "x01" ? game.remaining[player]! : game.points[player]!;
}

export const oneDecimal = (v: number) => v.toFixed(1);

/** The current turn: always the last one a state holds. */
export const currentTurn = (game: GameState): TurnSummary => game.turns[game.turns.length - 1]!;

/** The turn with this global index, if the state holds it: the current leg, or the turn just before it. */
export function turnAt(game: GameState, turn: number): TurnSummary | undefined {
  if (game.previousTurn?.turn === turn) return game.previousTurn;
  return turn >= game.firstTurn ? game.turns[turn - game.firstTurn] : undefined;
}
