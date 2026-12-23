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

/**
 * Whether this phone may make pictures now. The page doesn't say yet that it does, and nor do the TV and the privacy
 * page, so until then a key is not enough: only a browser test sets the second one.
 */
export function maySave(): boolean {
  try {
    return savedKey()?.saving === true && localStorage.getItem("knurl.training.trial") === "on";
  } catch {
    return false;
  }
}

/** Remembers that the server said so. Not for a phone that was turned off in the meantime. */
export function saveDeletes(deletes: number): void {
  const mine = savedKey();
  if (mine) saveKey({ ...mine, deletes });
}

/** Where pictures wait until they are sent. */
export const WAITING = "knurl-training";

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
