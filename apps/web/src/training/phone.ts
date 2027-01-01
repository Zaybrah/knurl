import type { Told } from "@knurl/protocol/training";
import { done } from "../browserStore";

export const KEY = "knurl.training";

/** What a phone keeps once its owner turned it on at /training. */
export interface TrainingKey {
  /** The phone's number on the server. */
  id: number;
  /** Lets it send pictures and delete its own; nothing else. Once the phone is off, only delete them: see OffKey. */
  key: string;
  /** The switch under Camera settings. */
  saving: boolean;
  /** Whether its camera log goes along. Absent on a phone that was turned on before that, until someone answers. */
  logs?: boolean;
  /** Its number, which each picture carries: the server gives it another one after a delete of all its pictures. */
  deletes?: number;
  /** It was turned on with a link, by someone without the private code. */
  link?: boolean;
  /** Its own user turned it on, on the camera page. */
  visitor?: boolean;
  /** What the page told before the yes of its user. Absent after a yes to the text from before that was kept. */
  told?: Told;
  /** Its user said yes to a board session, and AI services were named there. */
  ai?: boolean;
}

/**
 * What stays of a phone that is off: its key, until all that it sent is deleted. The server only lets it ask what is
 * left, and delete that. When the phone is turned on again it uses this key, so that it stays the same phone there.
 */
export interface OffKey {
  key: string;
  link?: boolean;
  visitor?: boolean;
  /** The server didn't know it any more as one that is on: its owner removed it. */
  removed?: boolean;
  /** Its user wants all of it deleted, and the server hasn't said yet that it is. */
  deleting?: boolean;
  /** It was asked to, and the answer got lost. */
  asked?: boolean;
  /** It was deleted. Whether it was downloaded before. */
  copies?: boolean;
  /** AI services were named before a yes, so copies can be there. */
  ai?: boolean;
}
const OFF = "knurl.training.off";

export function offKey(): OffKey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(OFF) ?? "null") as Partial<OffKey> | null;
    if (typeof saved?.key !== "string") return null;
    const is = (name: "link" | "visitor" | "removed" | "deleting" | "asked" | "ai") =>
      saved[name] === true && { [name]: true };
    return {
      key: saved.key,
      ...{ ...is("link"), ...is("visitor"), ...is("removed"), ...is("deleting"), ...is("asked"), ...is("ai") },
      ...(typeof saved.copies === "boolean" && { copies: saved.copies }),
    };
  } catch {
    return null;
  }
}

export function saveOff(off: OffKey | null): void {
  try {
    if (off) localStorage.setItem(OFF, JSON.stringify(off));
    else localStorage.removeItem(OFF);
  } catch {
    // Then it can't be tried again after a reload. The page says that it isn't deleted yet.
  }
}

const SENDING = "knurl.sendDarts";
/** Until when this phone can send something of a board session. Nobody may stop it there without being asked. */
export function sendsDarts(until: number | null): void {
  try {
    if (until === null) localStorage.removeItem(SENDING);
    else localStorage.setItem(SENDING, String(until));
  } catch {
    // Then the session page comes in again by itself.
  }
}
export function isSendingDarts(): boolean {
  try {
    return Number(localStorage.getItem(SENDING) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

/** This phone is off from now on. */
export function turnedOff(mine: TrainingKey, why: Pick<OffKey, "removed" | "deleting"> = {}): OffKey {
  const is = { ...(mine.link && { link: true }), ...(mine.visitor && { visitor: true }) };
  const off = { key: mine.key, ...is, ...((mine.ai || mine.told?.ai) && { ai: true }), ...why };
  saveOff(off);
  try {
    // Another yes, later, is not a yes to that.
    localStorage.removeItem("knurl.modelTrial");
  } catch {
    // It ends by itself.
  }
  // Somebody chose something about this phone, so the camera page doesn't ask it.
  answered();
  saveKey(null);
  return off;
}

export function savedKey(): TrainingKey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<TrainingKey> | null;
    if (typeof saved?.key !== "string" || typeof saved.id !== "number") return null;
    const deletes = typeof saved.deletes === "number" ? { deletes: saved.deletes } : {};
    const logs = typeof saved.logs === "boolean" && { logs: saved.logs };
    const link = saved.link === true && { link: true };
    const visitor = saved.visitor === true && { visitor: true };
    const told = typeof saved.told?.text === "number" && { told: saved.told };
    const ai = saved.ai === true && { ai: true };
    const { id, key } = { id: saved.id, key: saved.key };
    return { id, key, saving: saved.saving !== false, ...logs, ...deletes, ...link, ...visitor, ...told, ...ai };
  } catch {
    return null;
  }
}

/** After a yes to a board session that named AI services: for what the page of this phone says once all is deleted. */
export function saidWithNames(): void {
  const [mine, off] = [savedKey(), offKey()];
  if (mine) saveKey({ ...mine, ai: true });
  else if (off) saveOff({ ...off, ai: true });
}

/** Remembers that the server said so. Not for a phone that was turned off in the meantime. */
export function saveDeletes(deletes: number): void {
  const mine = savedKey();
  if (mine) saveKey({ ...mine, deletes });
}

const ASKED_KEY = "knurl.askedForPictures";
const ASK_DAYS = 3;
const dayOf = (now: number) => new Date(now).toLocaleDateString("sv");

/** The days on which the camera page asked whether it may save pictures, or null after an answer. */
function askedOn(): string[] | null {
  const saved = JSON.parse(localStorage.getItem(ASKED_KEY) ?? "[]") as unknown;
  return Array.isArray(saved) ? saved.filter((d): d is string => typeof d === "string") : null;
}

/** Whether the camera page may ask, or ask again: on three days at most, and never after an answer. */
export function mayAsk(now = Date.now()): boolean {
  try {
    const off = offKey();
    // One with only a key from its cookie never answered here, as far as this browser knows: see fromCookie.
    const isChosen = savedKey() !== null || (off !== null && (!off.visitor || off.removed === true));
    const days = isChosen ? null : askedOn();
    return days !== null && (days.includes(dayOf(now)) || days.length < ASK_DAYS);
  } catch {
    // It couldn't remember the answer either.
    return false;
  }
}

/** It is on the screen now. */
export function asked(now = Date.now()): void {
  try {
    const days = askedOn();
    if (days && !days.includes(dayOf(now))) localStorage.setItem(ASKED_KEY, JSON.stringify([...days, dayOf(now)]));
  } catch {
    // Then it asks once more.
  }
}

/** Somebody said yes or no, or used the switch. */
export function answered(): void {
  try {
    localStorage.setItem(ASKED_KEY, JSON.stringify("answered"));
  } catch {
    // Then it can ask again. Nothing is saved without a yes.
  }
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
