import {
  packPicture,
  TOLD_HEADER,
  toldHeader,
  TRAINING_CONTENT_TYPE,
  type Told,
  type TrainingPicture,
} from "@knurl/protocol/training";
import { packLog, TRAINING_LOG_CONTENT_TYPE, type TrainingLog } from "@knurl/protocol/training-log";
import { browserStore, done } from "../browserStore";
import { WAITING, WAITING_STORE } from "./phone";

export interface WaitingPicture {
  info: Omit<TrainingPicture, "age">;
  /** Date.now() when it was made. */
  at: number;
  jpeg: ArrayBuffer;
}
/** A part of the camera log. */
export interface WaitingLog {
  log: Omit<TrainingLog, "age" | "at">;
  /** Date.now() when it was made. */
  at: number;
  text: string;
}
/** `told`: what the yes was to when it was made. Another one can come while it waits. Absent for the old text. */
export type Waiting = (WaitingPicture | WaitingLog) & { told?: Told };
const isLog = (w: Waiting): w is WaitingLog & { told?: Told } => "log" in w;

interface Label {
  id: number;
  size: number;
  /** Someone changed the score: these stay longest. */
  person: boolean;
  /** A part of the log. */
  log: boolean;
  /** Date.now() when it was made. */
  at: number;
  /** The phone's number then. */
  deletes: number;
}

/**
 * What has to go first when there is no more room: an ordinary picture, then the log, then a picture of a person's change.
 * Nothing pushes out what is worth more.
 */
const worth = (l: Pick<Label, "person" | "log">) => (l.person ? 2 : l.log ? 1 : 0);

/** Where pictures and logs wait until they are sent, oldest first. */
export interface Shelf {
  add(item: Waiting, label: Omit<Label, "id">): Promise<Label>;
  list(): Promise<Label[]>;
  read(id: number): Promise<Waiting | undefined>;
  remove(ids: number[]): Promise<void>;
}

export type Trouble =
  /** Sending keeps failing; it goes on trying. */
  | "failing"
  /** The server takes no more until someone makes room. */
  | "no-room"
  /** This phone may no longer send. */
  | "removed"
  /** The most this phone may send in a day. */
  | "enough"
  /** The code that makes them couldn't be loaded. */
  | "not-loaded";

export interface OutboxState {
  /** Pictures, since the page opened. */
  sent: number;
  /** Pictures. */
  waiting: number;
  /** Parts of the log. */
  logsWaiting: number;
  /** When the last part of the log was made that was sent since the page opened. */
  logUntil: number | null;
  /** Some were thrown away, because there was no more room on this phone. */
  thrownAway: boolean;
  trouble: Trouble | null;
  /** Date.now() at the first of the failures in a row, or null. */
  failingSince: number | null;
}

export const MAX_WAITING_BYTES = 50_000_000;
/** The server takes nothing older: it no longer knows the game then. */
const TOO_OLD_MS = 48 * 3_600_000;
const GIVE_UP_MS = 30_000;
/** Slower than this, and the Wi-Fi has enough to do with the game. */
const SLOW_MS = 4000;
const RETRY_MS = 5000;
const RETRY_MAX_MS = 60_000;
/** A limit per minute asks for less than this; one per day for more. */
const DAY_LIMIT_S = 90;

interface Answer {
  status: number;
  retryAfter: number;
  /** What Knurl itself says. Something in front of it, such as a proxy during an update, says something else. */
  json: { error?: unknown; deletes?: unknown } | null;
}

export interface OutboxOptions {
  shelf: Shelf;
  /** The phone's own key, or null when it has none (any more). */
  key: () => string | null;
  /** The phone's number, as far as it knows, and who to tell when the server says another one. */
  deletes?: number;
  onDeletes?: (deletes: number) => void;
  /** What this phone's yes was to when this began. */
  told?: Told | undefined;
  now?: () => number;
  fetch?: typeof fetch;
  maxBytes?: number;
}

const NOTHING: OutboxState = {
  ...{ sent: 0, waiting: 0, logsWaiting: 0, logUntil: null, thrownAway: false, trouble: null, failingSince: null },
};

/**
 * Keeps the pictures and the log of this phone and sends them, one at a time. Scoring goes first: while a dart waits to be sent
 * nothing starts, and what is being sent is broken off and sent again later. On slow Wi-Fi the rest waits until the game
 * is over.
 */
export class Outbox {
  private state = NOTHING;
  private readonly listeners = new Set<() => void>();
  private labels: Label[] = [];
  /** Everything that touches the shelf, one after another. Never waits for the network. */
  private work: Promise<void>;
  private on = false;
  private off = false;
  private dartsWait = false;
  private playing = false;
  private slow = false;
  private sending: AbortController | null = null;
  /** A dart came while it was being sent. */
  private interrupted = false;
  private failures = 0;
  private known: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  private readonly fetch: typeof fetch;
  private readonly maxBytes: number;

  constructor(private readonly o: OutboxOptions) {
    this.known = o.deletes ?? 0;
    this.now = o.now ?? Date.now;
    this.fetch = o.fetch ?? ((...args) => fetch(...args));
    this.maxBytes = o.maxBytes ?? MAX_WAITING_BYTES;
    this.work = o.shelf.list().then(
      (labels) => {
        // From before a reload.
        this.labels = [...labels, ...this.labels];
        this.update({});
        this.next();
      },
      () => undefined,
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): OutboxState => this.state;

  /** Before this, and after `stop`, pictures are kept but none is sent. */
  start(): void {
    this.on = !this.off;
    this.next();
  }

  /** False once new pictures have nowhere to go: then making them is no use either. */
  takes(): boolean {
    return !this.off && (this.state.trouble === null || this.state.trouble === "failing");
  }

  /** The phone's number, for what is made now. */
  deletes(): number {
    return this.known;
  }

  add(item: Waiting): Promise<void> {
    return this.queue(async () => {
      if (!this.takes()) return;
      const about = isLog(item)
        ? { size: item.text.length, person: false, log: true, deletes: item.log.deletes }
        : {
            ...{ size: item.jpeg.byteLength, person: item.info.why === "person", log: false },
            deletes: item.info.deletes,
          };
      const gone: Label[] = [];
      let used = this.labels.reduce((sum, l) => sum + l.size, 0) + about.size;
      // The oldest first of each kind.
      for (const l of this.labels.filter((x) => worth(x) <= worth(about)).sort((a, b) => worth(a) - worth(b))) {
        if (used <= this.maxBytes) break;
        gone.push(l);
        used -= l.size;
      }
      if (gone.length > 0) await this.remove(gone);
      if (gone.length > 0 || used > this.maxBytes) this.update({ thrownAway: true });
      if (used > this.maxBytes) return;
      const { told } = this.o;
      this.labels.push(await this.o.shelf.add({ ...item, ...(told && { told }) }, { ...about, at: item.at }));
      this.update({});
      this.next();
    });
  }

  /** Called on each change of the game and of the darts on their way. */
  scoring({ dartsWait, playing }: { dartsWait: boolean; playing: boolean }): void {
    this.dartsWait = dartsWait;
    this.playing = playing;
    if (!playing) this.slow = false;
    if (dartsWait && this.sending) {
      this.interrupted = true;
      this.sending.abort();
    }
    this.next();
  }

  /** Deletes what waits. New ones are still welcome. */
  clear(): Promise<void> {
    return this.queue(async () => {
      await this.remove(await this.o.shelf.list());
      this.update({ thrownAway: false });
    });
  }

  /** The server said that it takes no more. */
  full(): void {
    this.update({ trouble: "no-room", failingSince: null });
  }

  /** Someone made room, or the phone is back online. */
  tryAgain(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.failures = 0;
    if (this.state.trouble !== "removed") this.update({ trouble: null, failingSince: null });
    this.next();
  }

  /** Nothing is made or sent any more, and what waits is deleted. */
  turnOff(): Promise<void> {
    this.off = true;
    this.stop();
    return this.queue(async () => {
      // Asked again: another tab may have added some.
      const all = await this.o.shelf.list();
      await this.remove(all);
      this.update({ thrownAway: false });
    });
  }

  /** The page closes. What waits is sent the next time. */
  stop(): void {
    this.on = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.sending?.abort();
  }

  private queue(work: () => Promise<void>): Promise<void> {
    // One that fails, such as on a full phone, only costs that picture.
    this.work = this.work.then(work).catch(() => undefined);
    return this.work;
  }

  private async remove(gone: Label[]): Promise<void> {
    const ids = new Set(gone.map((l) => l.id));
    // First here: when the shelf fails, the same one must not be tried again and again.
    this.labels = this.labels.filter((l) => !ids.has(l.id));
    await this.o.shelf.remove([...ids]);
  }

  /**
   * What the server will never take: too old, because it no longer knows the game; or from before a delete that this
   * phone has heard of. It refuses those too, but then one after another, and this phone would keep them until then.
   */
  private useless(): Label[] {
    return this.labels.filter((l) => l.deletes !== this.known || this.now() - l.at > TOO_OLD_MS);
  }

  private next(): void {
    const { trouble } = this.state;
    if (!this.on || this.sending) return;
    const useless = this.useless();
    if (useless.length > 0)
      return void this.queue(() => this.remove(useless)).then(() => {
        this.update({});
        this.next();
      });
    if (this.timer !== undefined || this.labels.length === 0) return;
    if (this.dartsWait || (this.slow && this.playing) || (trouble !== null && trouble !== "failing")) return;
    this.sending = new AbortController();
    this.interrupted = false;
    void this.send(this.labels[0]!).then(() => {
      this.sending = null;
      this.next();
    });
  }

  private async send(label: Label): Promise<void> {
    let item: Waiting | undefined;
    await this.queue(async () => void (item = await this.o.shelf.read(label.id)));
    if (!this.on) return;
    const key = this.o.key();
    if (key === null) return this.out();
    if (!item) return this.drop(label);
    const start = this.now();
    const answer = await this.post(key, item, Math.max(0, Math.round(start - item.at)));
    if (typeof answer?.json?.deletes === "number") this.heard(answer.json.deletes);
    if (!this.on) return;
    if (this.now() - start > SLOW_MS) this.slow = true;
    // Perhaps it arrived, but the server stores the same picture once.
    if (!answer && this.interrupted) return;
    if (answer?.status === 201) {
      await this.queue(() => this.remove([label]));
      this.failures = 0;
      return this.update({
        ...(label.log ? { logUntil: Math.max(this.state.logUntil ?? 0, label.at) } : { sent: this.state.sent + 1 }),
        ...{ trouble: null, failingSince: null },
      });
    }
    // The server will never want this one: its game is gone, or it isn't right.
    const status = typeof answer?.json?.error === "string" ? answer.status : null;
    if (status !== null && [400, 410, 413].includes(status)) return this.drop(label);
    if (status === 401 || status === 404) return this.out();
    if (status === 507) return this.update({ trouble: "no-room" });
    const wait = status === 429 ? answer!.retryAfter || 60 : null;
    if (wait !== null && wait > DAY_LIMIT_S) {
      this.update({ trouble: "enough", failingSince: null });
      return this.later(wait * 1000);
    }
    // Too many in a minute is no trouble: it goes on by itself.
    if (wait !== null) return this.later(wait * 1000);
    this.update({ trouble: "failing", failingSince: this.state.failingSince ?? this.now() });
    this.later(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.failures++));
  }

  /** The server says the phone's number in each answer. */
  heard(deletes: number): void {
    if (deletes === this.known) return;
    this.known = deletes;
    // Nothing of the log is there any more.
    this.update({ logUntil: null });
    this.o.onDeletes?.(deletes);
    this.next();
  }

  /** Its key doesn't work any more, and with another key these are never welcome again. */
  async out(): Promise<void> {
    await this.queue(async () => this.remove(await this.o.shelf.list()));
    this.update({ trouble: "removed" });
  }

  private async drop(label: Label): Promise<void> {
    await this.queue(() => this.remove([label]));
    this.update({});
  }

  private later(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.state.trouble === "enough") this.update({ trouble: null });
      this.next();
    }, ms);
  }

  /** Null without an answer. The time limit is for all of it: headers can come without the rest. */
  private async post(key: string, item: Waiting, age: number): Promise<Answer | null> {
    const { signal } = this.sending!;
    const late = setTimeout(() => this.sending?.abort(), GIVE_UP_MS);
    try {
      const [path, type, body] = isLog(item)
        ? (["logs", TRAINING_LOG_CONTENT_TYPE, packLog({ ...item.log, age, at: item.at }, utf8(item.text))] as const)
        : (["pictures", TRAINING_CONTENT_TYPE, packPicture({ ...item.info, age }, new Uint8Array(item.jpeg))] as const);
      const res = await this.fetch(`/api/training/${path}`, {
        method: "POST",
        headers: {
          ...{ authorization: `Bearer ${key}`, "content-type": type },
          ...(item.told && { [TOLD_HEADER]: toldHeader(item.told) }),
        },
        body,
        cache: "no-store",
        priority: "low",
        signal,
      });
      const text = await res.text();
      return { status: res.status, retryAfter: Number(res.headers.get("retry-after")), json: parsed(text) };
    } catch {
      return null;
    } finally {
      clearTimeout(late);
    }
  }

  private update(next: Partial<OutboxState>): void {
    const logsWaiting = this.labels.filter((l) => l.log).length;
    this.state = { ...this.state, ...next, waiting: this.labels.length - logsWaiting, logsWaiting };
    for (const listener of this.listeners) listener();
  }
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function parsed(text: string): Answer["json"] {
  try {
    const json: unknown = JSON.parse(text);
    return typeof json === "object" ? json : null;
  } catch {
    return null;
  }
}

/**
 * In this browser's IndexedDB. A picture's key holds all that its label does, so no picture is read to look through. A
 * part of a log also looks like a picture without anything in it. So a version of the app from before the logs sends that,
 * hears that it is nothing, and goes on with the next one.
 */
export function storedShelf(): Shelf {
  const run = browserStore(WAITING, WAITING_STORE);
  type Key = [id: number, size: number, kind: number, at: number, deletes: number];
  const LOG = 2;
  type Stored = WaitingPicture | (WaitingLog & { info: object; jpeg: ArrayBuffer });
  const keys = async (s: IDBObjectStore) => (await done(s.getAllKeys())) as Key[];
  return {
    add: (item, label) =>
      run("readwrite", async (s) => {
        const id = ((await keys(s)).at(-1)?.[0] ?? 0) + 1;
        const { size, person, log, at, deletes } = label;
        const key: Key = [id, size, log ? LOG : person ? 1 : 0, at, deletes];
        const stored: Stored = isLog(item) ? { ...item, info: {}, jpeg: new ArrayBuffer(0) } : item;
        await done(s.add(stored, key));
        return { id, ...label };
      }),
    list: () =>
      run("readonly", async (s) =>
        (await keys(s)).map(([id, size, kind, at, deletes]) => {
          return { id, size, person: kind === 1, log: kind === LOG, at, deletes };
        }),
      ),
    read: (id) =>
      run("readonly", (s) => done(s.get(IDBKeyRange.bound([id], [id + 1])) as IDBRequest<Stored | undefined>)),
    remove: (ids) =>
      run("readwrite", async (s) => {
        const gone = (await keys(s)).filter(([id]) => ids.includes(id));
        await Promise.all(gone.map((key) => done(s.delete(key))));
      }),
  };
}
