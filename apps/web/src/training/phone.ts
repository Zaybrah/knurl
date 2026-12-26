import { done } from "../browserStore";

export const KEY = "knurl.training";

/** What a phone keeps once its owner turned it on at /training. */
export interface TrainingKey {
  /** The phone's number on the server. */
  id: number;
  /** Lets it send pictures and delete its own; nothing else. */
  key: string;
  /** The switch under Camera settings. */
  saving: boolean;
  /** Its number, which each picture carries: the server gives it another one after a delete of all its pictures. */
  deletes?: number;
}

/**
 * What stays of a phone that was turned off, until the server has deleted all of it. `copies`: the pictures and logs are
 * deleted, and whether they were downloaded before.
 */
export interface LeavingKey {
  key: string;
  copies?: boolean;
  /** It was asked before, and the answer got lost. */
  asked?: boolean;
}
const LEAVING = "knurl.training.leaving";

export function leavingKey(): LeavingKey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LEAVING) ?? "null") as Partial<LeavingKey> | null;
    if (typeof saved?.key !== "string") return null;
    return {
      key: saved.key,
      ...(typeof saved.copies === "boolean" && { copies: saved.copies }),
      ...(saved.asked === true && { asked: true }),
    };
  } catch {
    return null;
  }
}

export function saveLeaving(leaving: LeavingKey | null): void {
  try {
    if (leaving) localStorage.setItem(LEAVING, JSON.stringify(leaving));
    else localStorage.removeItem(LEAVING);
  } catch {
    // Then it can't be tried again after a reload. The page says that it isn't deleted yet.
  }
}

export function savedKey(): TrainingKey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<TrainingKey> | null;
    if (typeof saved?.key !== "string" || typeof saved.id !== "number") return null;
    const deletes = typeof saved.deletes === "number" ? { deletes: saved.deletes } : {};
    return { id: saved.id, key: saved.key, saving: saved.saving !== false, ...deletes };
  } catch {
    return null;
  }
}

/** Remembers that the server said so. Not for a phone that was turned off in the meantime. */
export function saveDeletes(deletes: number): void {
  const mine = savedKey();
  if (mine) saveKey({ ...mine, deletes });
}

const WHOLE_KEY = "knurl.training.whole";
/** Pictures of the whole view show the most of the room. */
const WHOLE_PER_HOUR = 5;
const HOUR = 3_600_000;

/**
 * Whether one more picture of the whole view may be made now, and counts it. Kept on the phone and apart from the
 * switch and the key, so that a reload, or turning it off and on, doesn't start the count again.
 */
export function countWholeView(now = Date.now()): boolean {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WHOLE_KEY) ?? "[]");
    // Also after a small change of the clock; one from far ahead would block it for good.
    const last = (Array.isArray(saved) ? saved : []).filter(
      (t): t is number => typeof t === "number" && Math.abs(now - t) < HOUR,
    );
    if (last.length >= WHOLE_PER_HOUR) return false;
    localStorage.setItem(WHOLE_KEY, JSON.stringify([...last, now]));
    return true;
  } catch {
    // What can't be counted isn't made.
    return false;
  }
}

/** Where pictures wait until they are sent. */
export const WAITING = "knurl-training";
export const WAITING_STORE = "pictures";

/**
 * Throws away all that waits, without the code that makes and sends it. Not by deleting the database: another tab that
 * has it open, and is asleep, would hold that up.
 */
export async function emptyWaiting(): Promise<void> {
  const request = indexedDB.open(WAITING, 1);
  let isNew = false;
  request.onupgradeneeded = () => {
    // There is none, so nothing waits. This phone doesn't get one now either.
    isNew = true;
    request.transaction!.abort();
  };
  const db = await done(request).catch((e: unknown) => {
    if (!isNew) throw e;
    return null;
  });
  if (!db) return;
  try {
    const tx = db.transaction(WAITING_STORE, "readwrite");
    tx.objectStore(WAITING_STORE).clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("IndexedDB failed"));
    });
  } finally {
    db.close();
  }
}

/**
 * False when this browser keeps nothing: then the phone would have forgotten it after a reload. Without a key, or with
 * another one, what still waits is never sent: it goes.
 */
export function saveKey(key: TrainingKey | null): boolean {
  try {
    if (key?.key !== savedKey()?.key) indexedDB.deleteDatabase(WAITING);
  } catch {
    // No such storage here, so nothing waits in it.
  }
  try {
    if (key) localStorage.setItem(KEY, JSON.stringify(key));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
