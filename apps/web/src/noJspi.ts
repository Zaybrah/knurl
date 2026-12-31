/**
 * On some phones the jspi build of ONNX Runtime doesn't start, for example because the graphics chip is there but doesn't
 * work. Trying it first and then the other one takes two builds right after each other, the heaviest start there is. So the
 * phone remembers it.
 */
const KEY = "knurl.noJspi";
const REMEMBER_MS = 12 * 3_600_000;
/** In another version of Knurl or of ONNX Runtime it can work. */
const BY = `${__KNURL_VERSION__} ${__KNURL_ORT_DIR__}`;

/** Whether it didn't start here in the last 12 hours. What is older or of another version goes. */
export function jspiFails(now = Date.now()): boolean {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept === null) return false;
    const { at, by } = (JSON.parse(kept) ?? {}) as { at?: unknown; by?: unknown };
    if (by === BY && typeof at === "number" && at <= now && now - at < REMEMBER_MS) return true;
    localStorage.removeItem(KEY);
  } catch {
    // Without a storage, or with something else in it, the page tries it each time.
  }
  return false;
}

export function rememberJspiFails(now = Date.now()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: now, by: BY }));
  } catch {
    // Then it tries again the next time.
  }
}
