/**
 * A browser that closes a page by itself, for example because the phone runs out of memory, says so to nobody: the page
 * just opens again. So a note says that the camera page is open, and goes when it is closed or put away. When the next page
 * finds one, the last page ended without a goodbye.
 */
const OPEN = "knurl.cameraOpen";
/** When that happened soon after a page had opened. */
const LOST = "knurl.cameraLost";
const LOCK = "knurl-camera-open";

/** The note is written this often at first, and later less often. */
const TICK_MS = 1000;
const FIRST_MS = 5 * 60_000;
const LATER_MS = 10_000;
/** A page that went within this time went soon. */
export const SOON_MS = 2 * 60_000;
const REMEMBER_MS = 12 * 3_600_000;

const DOING = ["runtime", "model", "looking", "check-loads", "check"] as const;
/** What the page does: loads ONNX Runtime, starts the model, looks, loads the model that checks the 20, or has it. */
export type Doing = (typeof DOING)[number];

interface Note {
  /** When the page opened, by the phone's clock. */
  at: number;
  /** When the note was written. */
  seen: number;
  doing: Doing;
  looks: number;
}

/** A page that ended without a goodbye. Times in ms. */
export interface LostPage {
  /** How long it was open, as far as its note says. */
  after: number;
  doing: Doing;
  /** How often it had looked. */
  looks: number;
  /** How long before this page opened. */
  ago: number;
  /** How many pages went so soon after they opened, in the last 12 hours. With this one, if it did. */
  soon: number;
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const read = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
};
/** Null: deletes it. */
const write = (key: string, value: object | null): void => {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    // Without a storage nobody hears of it.
  }
};

function noteThere(): Note | null {
  const { at, seen, doing, looks } = (read(OPEN) ?? {}) as Partial<Record<keyof Note, unknown>>;
  const isRight = isCount(at) && isCount(seen) && seen >= at && isCount(looks) && DOING.includes(doing as Doing);
  return isRight ? { at, seen, doing: doing as Doing, looks } : null;
}

/** When pages went soon, without what is older than 12 hours. */
function soonLost(now: number): number[] {
  const all = read(LOST);
  return (Array.isArray(all) ? all : []).filter((t) => isCount(t) && Math.abs(now - t) < REMEMBER_MS) as number[];
}
/** For when the camera page opens, also with the camera off: after 12 hours nothing of it stays on the phone. */
export function forgetOldNotes(now = Date.now()): void {
  const soon = soonLost(now);
  write(LOST, soon.length > 0 ? soon : null);
}

/**
 * Keeps the note while the camera is on. `looks`: how often the page has looked. `lost` hears of a last page that ended
 * without a goodbye. Returns what to call when the camera is turned off.
 */
export function keepOpenNote(
  doing: () => Doing,
  looks: () => number,
  lost: (page: LostPage) => void,
  now: () => number = Date.now,
): () => void {
  const at = now();
  let written = -Infinity;
  /** The note is this page's to write. */
  let isMine = false;
  let isOver = false;
  let letGo = () => {};

  const put = (when: number) => {
    written = when;
    write(OPEN, { at, seen: when, doing: doing(), looks: looks() });
  };
  const tick = () => {
    const when = now();
    if (!isMine || document.visibilityState === "hidden") return;
    if (when - at < FIRST_MS || when - written >= LATER_MS) put(when);
  };
  const goodbye = () => {
    if (isMine) write(OPEN, null);
    // Back in view, there is one again at once.
    written = -Infinity;
  };
  const seen = () => (document.visibilityState === "hidden" ? goodbye() : tick());

  const begin = () => {
    if (isOver) return;
    const last = noteThere();
    isMine = true;
    if (last) {
      const after = last.seen - last.at;
      if (after < SOON_MS) write(LOST, [...soonLost(at), last.seen]);
      forgetOldNotes(at);
      const soon = soonLost(at);
      lost({ after, doing: last.doing, looks: last.looks, ago: Math.max(0, at - last.seen), soon: soon.length });
    }
    // Also when nobody sees the page: then there is no note.
    write(OPEN, null);
    tick();
  };
  // A page in another tab has a note of its own, and that one isn't lost. This one waits until the other is gone. Then its
  // note is gone too, or it is a lost page.
  const { locks } = navigator as { locks?: LockManager };
  if (locks)
    locks
      .request(LOCK, () => {
        begin();
        return isOver ? undefined : new Promise<void>((resolve) => (letGo = resolve));
      })
      .catch(() => isMine || begin());
  else begin();

  const timer = setInterval(tick, TICK_MS);
  window.addEventListener("pagehide", goodbye);
  window.addEventListener("pageshow", seen);
  document.addEventListener("visibilitychange", seen);
  return () => {
    isOver = true;
    clearInterval(timer);
    window.removeEventListener("pagehide", goodbye);
    window.removeEventListener("pageshow", seen);
    document.removeEventListener("visibilitychange", seen);
    goodbye();
    isMine = false;
    letGo();
  };
}
