import { fromSnapshot, type GameSnapshot, type ServerMessage } from "@knurl/protocol";
import { windowState, type GameState, type TurnSummary } from "@knurl/rules";
import { useEffect, useMemo, useRef, useState } from "react";
import { turnAt } from "./format";
import type { RoomObserver } from "./useRoom";

type State = Extract<ServerMessage, { type: "state" }>;

/** So long the news of the other home stays. On a remote it can have to wait for somebody who is fixing a dart. */
const NEWS_MS = 10_000;
export const NEWS_WAITS_MS = 15_000;

const played = (snapshot: GameSnapshot): GameState => windowState(fromSnapshot(snapshot));
const segments = ({ darts }: TurnSummary) => darts.map((d) => d.segment);

/**
 * What the other home changed in a turn that was over, so that nobody changes a score unseen. Null when it is nothing like
 * that. `board`: where this device is. `before`: the game as it was.
 */
export function newsFrom(before: GameSnapshot | null, { game: after, cause, held }: State, board: number | undefined) {
  if (!before || !after || before.id !== after.id || !after.config.boards || !cause) return null;
  if (board === undefined || cause.by.board === undefined || cause.by.board === board) return null;
  const { command } = cause;
  const [was, is] = [played(before), played(after)];
  const turn = command.type === "correct" ? command.turn : is.turnIndex;
  const [old, now] = [turnAt(was, turn), turnAt(is, turn)];
  if (!old || !now) return null;
  const name = after.config.players[now.player]!;
  // Back to their turn. A dart that was thrown here just then waits.
  if (is.turnIndex < was.turnIndex && is.legWinner === null)
    return `${name}'s turn goes on.${held ? " Your dart counts when you're up." : ""}`;
  if (command.type !== "correct" || turn >= was.turnIndex) return null;
  const [from, to] = [segments(old), segments(now)];
  const changed = to.flatMap((s, i) => (s === from[i] ? [] : [i]));
  if (changed.length === 0) return null;
  const [i] = changed as [number];
  const isWon = is.turnIndex < was.turnIndex;
  if (changed.length > 1) return `${name}'s last visit is ${now.scored} now. It was ${old.scored}.`;
  const dart = `${name}'s dart ${i + 1} is ${to[i]} now.`;
  if (!isWon) return `${dart} It was ${from[i]}.`;
  // In Cricket somebody else can win by it: fewer points for one is enough for the other.
  const winner = after.config.players[is.legWinner!]!;
  return is.legWinner === now.player
    ? `${dart} That's a win, and your darts after it are gone.`
    : `${dart} ${winner} wins with that, and the darts after it are gone.`;
}

/** Follows the game, for the news in it. A second change of the same visit while the first one shows is told with it. */
export class HomesNews {
  private game: GameSnapshot | null = null;
  /** What the game was before the news that shows. */
  private first: { game: GameSnapshot; at: number } | null = null;

  heard(m: State, board: number | undefined, at: number): string | null {
    const { game, first } = this;
    this.game = m.game;
    const text = newsFrom(game, m, board);
    if (!text) return null;
    const isMore = first !== null && at - first.at < NEWS_MS;
    if (!isMore) this.first = { game: game!, at };
    // A win is said of the dart that made it.
    const isWon = m.game!.turns.length < game!.turns.length;
    return (isMore && !isWon && newsFrom(first.game, m, board)) || text;
  }
}

/** The news of the other home, for 10 seconds, and what has to see the messages for it. A new object for each news. */
export function useHomesNews(ms = NEWS_MS): { news: { text: string } | null; observer: RoomObserver } {
  const [news, setNews] = useState<{ text: string } | null>(null);
  const board = useRef<number>(undefined);
  const [all] = useState(() => new HomesNews());
  const observer = useMemo(
    () => ({
      sent: () => undefined,
      received: (m: ServerMessage) => {
        if (m.type === "welcome") board.current = m.board;
        if (m.type !== "state") return;
        const text = all.heard(m, board.current, performance.now());
        if (text) setNews({ text });
      },
    }),
    [all],
  );
  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => setNews(null), ms);
    return () => clearTimeout(timer);
  }, [news, ms]);
  return { news, observer };
}
