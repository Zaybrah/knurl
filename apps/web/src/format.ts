import type { DartSlot, VisitTotal } from "@knurl/ui";
import type { CheckoutsConfig, GameConfig, GameState, TurnSummary } from "@knurl/rules";

/** When the cameras saw a fourth dart in a visit: one of its three is probably wrong. */
export const CHECK_DARTS = "Check the darts first";

/** Checkout practice's finishes, as the setup form and labels name them. */
export const CHECKOUT_RANGE_LABELS = { low: "Up to 60", mid: "61–100", high: "101–170", all: "All" } as const;

const checkoutsLabel = (range: CheckoutsConfig["range"]) =>
  `Checkouts · ${range === "all" ? "2–170" : CHECKOUT_RANGE_LABELS[range]}`;

const PRACTICE_LABELS = {
  "121": "121",
  doubles: "Weakest doubles",
  "high-score": "High score",
  "halve-it": "Halve it",
  shanghai: "Shanghai",
} as const;

/** "501 · Double out · First to 3 legs", "Cricket · Cut-throat", "Checkouts · 61–100". */
export function gameLabel(config: GameConfig): string {
  const legs = (config.legs ?? 1) > 1 ? ` · First to ${config.legs} legs` : "";
  if (config.kind === "cricket") return (config.mode === "cutthroat" ? "Cricket · Cut-throat" : "Cricket") + legs;
  if (config.kind === "clock") {
    return `Around the clock${config.mode === "any" ? "" : config.mode === "doubles" ? " · Doubles" : " · Trebles"}${legs}`;
  }
  if (config.kind === "bobs27") return "Bob's 27";
  if (config.kind === "checkout") return checkoutsLabel(config.range);
  if (config.kind === "practice") {
    if (config.game === "checkouts") return checkoutsLabel(config.range);
    return PRACTICE_LABELS[config.game];
  }
  const out = { double: "Double out", master: "Master out", straight: "Straight out" }[config.outMode];
  return `${config.startScore} · ${out}${config.inMode === "double" ? " · Double in" : ""}${legs}`;
}

/** A turn's darts as @knurl/ui dart slots; `compact` keeps notes short for narrow rows. */
export function slotsFor(
  turn: TurnSummary | undefined,
  kind: GameState["kind"],
  compact = false,
): (DartSlot | undefined)[] {
  if (!turn) return [];
  return turn.darts.map((d, i) => {
    const slot: DartSlot = {
      segment: d.segment,
      points: kind === "x01" || kind === "bobs27" || kind === "checkout" || kind === "scoring" ? d.points : d.marks,
    };
    // Practice: whether the dart hit what the player aimed at.
    if (kind === "clock" || kind === "doubles") slot.note = d.marks > 0 ? "Hit" : "–";
    if (kind === "bobs27" && d.marks === 0) slot.note = "–";
    if (kind === "scoring" && d.points === 0) slot.note = "–";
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

/**
 * Score shown for a player: remaining (X01), points (Cricket), targets done (Around the Clock), score
 * (Bob's 27), finishes made (checkout practice and 121) or darts that hit (weakest doubles).
 */
export function scoreOf(game: GameState, player: number): number {
  if (game.kind === "x01") return game.remaining[player]!;
  if (game.kind === "cricket") return game.points[player]!;
  if (game.kind === "checkout") return game.made[player]!;
  return game.kind === "clock" ? game.next[player]! : game.scores[player]!;
}

export const oneDecimal = (v: number) => v.toFixed(1);

/** The current turn: always the last one a state holds. */
export const currentTurn = (game: GameState): TurnSummary => game.turns[game.turns.length - 1]!;

/** The turn with this global index, if the state holds it: the current leg, or the turn just before it. */
export function turnAt(game: GameState, turn: number): TurnSummary | undefined {
  if (game.previousTurn?.turn === turn) return game.previousTurn;
  return turn >= game.firstTurn ? game.turns[turn - game.firstTurn] : undefined;
}

/** "Ann", "Ann and Bob", "Ann, Bob and Cy". */
export const joinNames = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
