/** In this tab: with it the computer is the same one again after a reload, and goes on offering itself. */
const KEY = "knurl.countKey";

export function keptKey(room: string): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { room: string; key: string } | null;
    return s?.room === room ? s.key : null;
  } catch {
    return null;
  }
}
/** Null: somebody stopped it, so the next time it's another computer. */
export function keepKey(room: string, key: string | null): void {
  try {
    if (key === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify({ room, key }));
  } catch {
    // Private mode: after a reload it's another computer.
  }
}
