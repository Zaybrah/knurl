/**
 * A browser that closes a page by itself, for example because the phone runs out of memory, says so to nobody: the page
 * just opens again. So a note says that the camera page is open, and goes when it is closed or put away. When the next page
 * finds one, the last page ended without a goodbye.
 */
const OPEN = "knurl.cameraOpen";
/** What is remembered of pages that went soon after they had opened. */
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

/** So many in a row, and the camera goes on without the graphics card for the rest of the evening. */
const MOST_IN_A_ROW = 2;
interface Lost {
  /** When each of them went. */
  times: number[];
  /** How many went since the last page that stayed. */
  row: number;
  /** Until when the camera works without the graphics card. */
  until: number | null;
}

/** Without what is older than 12 hours. */
function lostThere(now: number): Lost {
  const all = read(LOST);
  // A version of Knurl before this one only wrote the times.
  const { times, row, until } = (Array.isArray(all) ? { times: all } : (all ?? {})) as Partial<
    Record<keyof Lost, unknown>
  >;
  const isRecent = (t: unknown): t is number => isCount(t) && Math.abs(now - t) < REMEMBER_MS;
  const recent = Array.isArray(times) ? times.filter(isRecent) : [];
  return {
    times: recent,
    row: recent.length > 0 && isCount(row) ? row : 0,
    until: isCount(until) && until > now && until - now <= REMEMBER_MS ? until : null,
  };
}
const keepLost = (lost: Lost) => write(LOST, lost.times.length > 0 || lost.until !== null ? lost : null);

/** For when the camera page opens, also with the camera off: after 12 hours nothing of it stays on the phone. */
export const forgetOldNotes = (now = Date.now()): void => keepLost(lostThere(now));
/** Until when the camera works without the graphics card, because the browser closed the page twice in a row. Or null. */
export const plainUntil = (now = Date.now()): number | null => lostThere(now).until;
/** Somebody wants to try it with the graphics card again, from the next time that the page is loaded. */
export const withCardAgain = (now = Date.now()): void => keepLost({ ...lostThere(now), row: 0, until: null });

const WAIT_MS = 1000;
let known = () => {};
const isKnown = new Promise<void>((resolve) => (known = resolve));
/** How the last page ended. Not when a page in another tab is still open: that can take for ever. */
export const lastPageKnown = (): Promise<void> =>
  Promise.race([isKnown, new Promise<void>((resolve) => setTimeout(resolve, WAIT_MS))]);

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
  /** This page didn't go soon. */
  let hasStayed = false;
  let letGo = () => {};

  const put = (when: number) => {
    written = when;
    write(OPEN, { at, seen: when, doing: doing(), looks: looks() });
  };
  const tick = () => {
    const when = now();
    if (!isMine || document.visibilityState === "hidden") return;
    if (!hasStayed && when - at >= SOON_MS) {
      hasStayed = true;
      keepLost({ ...lostThere(when), row: 0 });
    }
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
      if (after < SOON_MS) {
        const { times, row, until } = lostThere(at);
        const isTooMany = row + 1 >= MOST_IN_A_ROW;
        keepLost({ times: [...times, last.seen], row: row + 1, until: until ?? (isTooMany ? at + REMEMBER_MS : null) });
      }
      const soon = lostThere(at).times.length;
      lost({ after, doing: last.doing, looks: last.looks, ago: Math.max(0, at - last.seen), soon });
    }
    // Also when nobody sees the page: then there is no note.
    write(OPEN, null);
    known();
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
