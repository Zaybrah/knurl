export async function createRoom(): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/rooms", { method: "POST" });
  } catch {
    throw new Error("Cannot reach the Knurl server. Check your connection and try again.");
  }
  if (res.status === 429) throw new Error("Too many rooms created from this network; try again in a minute");
  if (!res.ok) throw new Error(`Could not create a room (${res.status})`);
  return ((await res.json()) as { code: string }).code;
}

/** True if the room exists, false if not; throws when the server cannot be reached or fails. */
export async function roomExists(code: string): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
  } catch {
    throw new Error("Cannot reach the Knurl server. Check your connection and try again.");
  }
  if (res.status === 404) return false;
  if (res.status === 429) throw new Error("Too many tries from this network; try again in a minute");
  if (!res.ok) throw new Error(`The server could not look up the room (${res.status})`);
  return true;
}

/** `key`: of a board, for one more device there. Behind the #, so it never goes to a server or into a log. */
export function joinUrl(code: string, key?: string): string {
  return `${location.origin}/r/${code}${key ? `#${key}` : ""}`;
}
