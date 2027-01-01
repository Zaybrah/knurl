import { DOUBLES, type CheckoutState, type DoublesState, type GameState, type Segment } from "@knurl/rules";
import { doublesSoFar } from "./practice";
import { doubleName } from "./progress";

/** The games that end with a list of what everybody made and missed, where others have a picture of the darts. */
export type ListedState = CheckoutState | DoublesState;
export const hasList = (g: GameState): g is ListedState => g.kind === "checkout" || g.kind === "doubles";

export interface ListCell {
  /** "121", "D7", "Bull". */
  name: string;
  isMade: boolean;
  /** A check or a cross, and what stands next to it: the turn. Without one only the text. */
  mark: "check" | "cross" | null;
  text: string;
  /** For screen readers. */
  said: string;
}

/** One row for each player, in the throwing order. */
export function listRows(game: ListedState): ListCell[][] {
  if (game.kind === "checkout")
    return game.rounds.map((rounds) => {
      // Checkouts from low to high, to show where somebody starts to miss. In 121 the order tells how it went.
      const sorted = game.game === "checkouts" ? [...rounds].sort((a, b) => a.finish - b.finish) : rounds;
      return sorted.map(({ finish, madeIn }) => {
        const turn = game.turnsEach > 1 && madeIn !== null ? ` in turn ${madeIn}` : "";
        return {
          name: String(finish),
          isMade: madeIn !== null,
          mark: madeIn === null ? "cross" : "check",
          text: turn && String(madeIn),
          said: `${finish}, ${madeIn === null ? "missed" : `made${turn}`}`,
        };
      });
    });
  return game.rounds.map((_, p) =>
    DOUBLES.flatMap((double) => {
      const { darts, hits } = atDouble(game, p, double);
      const name = doubleName(double);
      const of = `${hits} of ${darts}`;
      return darts ? [{ name, isMade: hits > 0, mark: null, text: of, said: `${name}, ${of} darts` }] : [];
    }),
  );
}

function atDouble(game: DoublesState, p: number, double: Segment) {
  const rounds = game.rounds[p]!.filter((r) => r.double === double);
  return { darts: rounds.reduce((n, r) => n + r.darts, 0), hits: rounds.reduce((n, r) => n + r.hits, 0) };
}

/** What counts, as the list and a remote show it: "6 of 10", "122", "6 of 30". */
export function listScore(game: ListedState, p: number): { value: string; of?: string } {
  if (game.kind === "doubles") return { value: String(game.scores[p]), of: `of ${doublesSoFar(game, p).darts}` };
  if (game.game === "121") return { value: String(game.scores[p] || "–") };
  return { value: String(game.made[p]), of: `of ${game.total}` };
}

/** Under the result on a remote, where the list doesn't fit. */
export function listText(game: ListedState): string {
  const { players } = game.log.config;
  if (players.length > 1) {
    const all = players.map((name, p) => {
      const { value, of } = listScore(game, p);
      return `${name} ${value === "–" ? "none" : value}${of ? ` ${of}` : ""}`;
    });
    return `${all.join(" · ")}. The list is on the scoreboard.`;
  }
  const cells = listRows(game)[0]!;
  const words = game.kind === "doubles" ? ["Hit", "Not hit"] : ["Made", "Missed"];
  return [true, false]
    .flatMap((isMade, i) => {
      const names = cells.filter((c) => c.isMade === isMade).map((c) => c.name);
      return names.length > 0 ? [`${words[i]}: ${names.join(", ")}.`] : [];
    })
    .join(" ");
}

/** What a rematch of it does. */
export function rematchText(game: ListedState): string {
  const next = game.log.config.players[1];
  const starts = next === undefined ? "" : `, and ${next} throws first`;
  if (game.kind === "doubles") return `A rematch picks your doubles again, with these darts included${starts}.`;
  if (game.game === "checkouts") return `A rematch deals ${game.total} new finishes${starts}.`;
  return next === undefined ? "Rematch to start at 121 again." : `In a rematch, ${next} throws first.`;
}

/** Of who played alone: how the double that looked weakest went. */
export function weakestNow(game: ListedState): string | null {
  if (game.kind !== "doubles" || game.deals.length > 1) return null;
  const was = game.deals[0]!.weakest[0];
  if (!was) return null;
  const now = atDouble(game, 0, was.double);
  const name = was.double === "DB" ? "The bull" : was.double;
  return `${name} was ${was.hits} of ${was.darts} before this game. Now it's ${was.hits + now.hits} of ${was.darts + now.darts}.`;
}
