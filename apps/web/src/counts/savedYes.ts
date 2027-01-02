/** In this tab: the computer that somebody said yes to, by its name. A reload keeps it. */
const KEY = "knurl.countedBy";

export function savedYes(room: string): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { room: string; name: string } | null;
    return s?.room === room ? s.name : null;
  } catch {
    return null;
  }
}
export function saveYes(room: string, name: string | null): void {
  try {
    if (name === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify({ room, name }));
  } catch {
    // Private mode: it lasts until the page is closed or loaded again.
  }
}
