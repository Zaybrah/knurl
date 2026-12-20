import { playerId, playerName } from "@knurl/protocol";

/** The stats page of a player in a room. The name travels as a player id, never as a raw path segment. */
export const statsPath = (code: string, name: string) => `/r/${code}/stats/${playerId(name)}`;

/** The player name from a stats page path, or null when the id is not valid. */
export function statsName(pathname = location.pathname): string | null {
  const id = pathname.split("/")[4];
  return id === undefined ? null : playerName(id);
}
