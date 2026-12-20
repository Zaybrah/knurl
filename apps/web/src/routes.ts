import { playerId, playerName } from "@knurl/protocol";

/** The stats page of a player in a room. The name travels as a player id, never as a raw path segment. */
export const statsPath = (code: string, name: string) => `/r/${code}/stats/${playerId(name)}`;

/** A room's past games, and one of them. */
export const gamesPath = (code: string) => `/r/${code}/games`;
export const gamePath = (code: string, id: string) => `/r/${code}/games/${encodeURIComponent(id)}`;

/** The raw last segment of a stats page path, still percent-encoded. */
export const statsSegment = (pathname = location.pathname) => pathname.split("/")[4] ?? "";

/** The player name from a stats page path, or null when the id is not valid. */
export function statsName(pathname = location.pathname): string | null {
  const id = statsSegment(pathname);
  return id === "" ? null : playerName(id);
}

/**
 * The name in a stats link from before player ids (/r/CODE/stats/Ann, percent-encoded), or null when
 * the segment cannot be a name.
 */
export function legacyStatsName(pathname = location.pathname): string | null {
  try {
    const name = decodeURIComponent(statsSegment(pathname)).trim();
    return name.length > 0 && name.length <= 24 ? name : null;
  } catch {
    return null;
  }
}
