import { hasWinner, isComputer, type GameConfig, type PlayerStats } from "@knurl/rules";
import { useEffect, useState } from "react";
import { joinNames } from "./format";

/** A past game as GET /api/rooms/:code/games lists it. */
export interface GameItem {
  id: string;
  kind: GameConfig["kind"];
  config: GameConfig;
  players: string[];
  status: "active" | "finished" | "abandoned";
  winner: number | null;
  /** A shared top score (Bob's 27): `winner` is then the first of them in the throwing order. */
  tie?: { players: number[]; score: number };
  legsWon: number[];
  darts: number;
  createdAt: number;
  updatedAt: number;
}

/** One game with each player's stats over the whole match (GET /api/rooms/:code/games/:id). */
export interface GameDetail extends GameItem {
  stats: PlayerStats[];
  /** In practice with finishes, for each player: the highest one. */
  highest?: (number | null)[];
}

export type Load<T> =
  { kind: "loading" } | { kind: "missing" } | { kind: "error"; message: string } | { kind: "done"; data: T };

/** Fetches JSON once per url (and again on retry()); a 404 is "missing", not an error. */
export function useJson<T>(url: string | null): { load: Load<T>; retry: () => void } {
  const [state, setState] = useState<{ url: string | null; attempt: number; load: Load<T> }>({
    url,
    attempt: 0,
    load: { kind: "loading" },
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (url === null) return;
    let cancelled = false;
    fetch(url)
      .then(async (res) => {
        if (res.status === 404) return { kind: "missing" } as const;
        if (!res.ok) throw new Error(`The server could not load this (${res.status}).`);
        return { kind: "done", data: (await res.json()) as T } as const;
      })
      .then(
        (load) => !cancelled && setState({ url, attempt, load }),
        (e: unknown) =>
          !cancelled &&
          setState({
            url,
            attempt,
            load: {
              kind: "error",
              message:
                e instanceof TypeError ? "Cannot reach the Knurl server." : e instanceof Error ? e.message : String(e),
            },
          }),
      );
    return () => {
      cancelled = true;
    };
  }, [url, attempt]);
  const current = state.url === url && state.attempt === attempt ? state.load : ({ kind: "loading" } as const);
  return { load: current, retry: () => setAttempt((a) => a + 1) };
}

export const roomGamesUrl = (code: string) => `/api/rooms/${encodeURIComponent(code)}/games`;

const key = (name: string) => name.trim().toLocaleLowerCase("en");
const DEFAULT_NAME = /^player \d+$/i;

/**
 * The room's recent players, most recent first, each once (names match case-insensitively; the most
 * recent spelling wins), without the setup form's default "Player 2" names and without the computer.
 */
export function recentPlayers(
  games: readonly (Pick<GameItem, "players"> & Partial<Pick<GameItem, "config">>)[],
  limit = 8,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of games) {
    for (const [seat, name] of g.players.entries()) {
      if (g.config && isComputer(g.config, seat)) continue;
      const k = key(name);
      if (k === "" || DEFAULT_NAME.test(k) || seen.has(k)) continue;
      seen.add(k);
      out.push(name.trim());
      if (out.length === limit) return out;
    }
  }
  return out;
}

/** "Ann won", "Ann won 3–1", "Ann and Bob tied on 85", "Finished" (one player), "Abandoned", "In progress". */
export function resultText(
  g: Pick<GameItem, "status" | "winner" | "players" | "legsWon" | "config"> & Pick<Partial<GameItem>, "tie">,
): string {
  if (g.status === "active") return "In progress";
  if (g.status === "abandoned" || g.winner === null) return "Abandoned";
  // The score in 121 is a finish.
  if (g.tie?.score === 0 && g.config.kind === "practice" && g.config.game === "121") return "No finish";
  if (g.tie) return `${joinNames(g.tie.players.map((p) => g.players[p] ?? "?"))} tied on ${g.tie.score}`;
  // Alone, nobody "won": the game page has the score.
  if (g.players.length === 1 || !hasWinner(g.config)) return "Finished";
  const name = g.players[g.winner] ?? "?";
  if ((g.config.legs ?? 1) <= 1) return `${name} won`;
  const best = Math.max(0, ...g.legsWon.filter((_, i) => i !== g.winner));
  return `${name} won ${g.legsWon[g.winner]}–${best}`;
}

/** "20 Dec 2026, 21:05" in the device's language. */
export const whenText = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "Ann vs Bob", or "Ann, Bob and Cara". */
export function playersText(players: readonly string[]): string {
  if (players.length <= 1) return players[0] ?? "";
  if (players.length === 2) return `${players[0]} vs ${players[1]}`;
  return `${players.slice(0, -1).join(", ")} and ${players.at(-1)}`;
}
