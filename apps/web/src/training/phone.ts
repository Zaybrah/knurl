const KEY = "knurl.training";

/** What a phone keeps once its owner turned it on at /training. */
export interface TrainingKey {
  /** The phone's number on the server. */
  id: number;
  /** Lets it send pictures and delete its own; nothing else. */
  key: string;
  /** The switch under Camera settings. */
  saving: boolean;
}

export function savedKey(): TrainingKey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<TrainingKey> | null;
    if (typeof saved?.key !== "string" || typeof saved.id !== "number") return null;
    return { id: saved.id, key: saved.key, saving: saved.saving !== false };
  } catch {
    return null;
  }
}

/** False when this browser keeps nothing: then the phone would have forgotten it after a reload. */
export function saveKey(key: TrainingKey | null): boolean {
  try {
    if (key) localStorage.setItem(KEY, JSON.stringify(key));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
