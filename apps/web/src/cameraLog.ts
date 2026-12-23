import type { DetectionResult } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import type { QueuedCommand } from "./pending";

/** Where the log is kept: in pieces, so the oldest can go without rewriting the rest. */
export interface Pieces {
  /** Returns the id of the new piece. */
  add(text: string): Promise<number>;
  /** Oldest first. */
  list(): Promise<{ id: number; size: number }[]>;
  remove(ids: number[]): Promise<void>;
  /** Oldest first. */
  read(): Promise<string[]>;
}

export interface LogState {
  recording: boolean;
  /** What is stored, in bytes. */
  size: number;
  /** At the size limit: each new part replaces the oldest one. */
  full: boolean;
  problem: string | null;
}

/** About 4 hours at 10 frames a second. */
export const MAX_LOG_BYTES = 20_000_000;
const PIECE_BYTES = 32_000;
/** A reload, a crash or an empty battery loses at most this much. */
const STORE_EVERY_MS = 5000;

const round = (n: number, digits: number) => Number(n.toFixed(digits));

/**
 * What the camera model saw and what this phone sent, so a mistake can be looked up afterwards. Only while the
 * player records, and only on this phone: it leaves it as a file the player saves. One JSON object per line; see
 * docs/camera-log.md. Never put pictures, player names, the room code or `view.id` in it: people share these files.
 */
export class CameraLog {
  private state: LogState = { recording: false, size: 0, full: false, problem: null };
  private readonly listeners = new Set<() => void>();
  private lines: string[] = [];
  private length = 0;
  private storedAt = 0;
  private stored: { id: number; size: number }[] = [];
  private frameSize = "";
  /** Everything that touches the pieces, one after another. */
  private work: Promise<void>;

  constructor(
    private readonly pieces: Pieces,
    private readonly now: () => number = Date.now,
    private readonly maxBytes = MAX_LOG_BYTES,
  ) {
    this.work = pieces.list().then(
      (list) => {
        this.stored = list;
        // From before a reload. It stays just below the limit, by at most one piece.
        this.update({ full: list.reduce((sum, p) => sum + p.size, 0) > this.maxBytes - 2 * PIECE_BYTES });
      },
      () => undefined, // Said when someone starts recording and storing fails.
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): LogState => this.state;

  start(about: Record<string, unknown>): void {
    if (this.state.recording) return;
    this.storedAt = this.now();
    this.frameSize = "";
    this.update({ recording: true, problem: null });
    this.write({ type: "start", format: 1, ...about });
  }

  stop(): Promise<void> {
    this.write({ type: "stop" });
    this.update({ recording: false });
    return this.store();
  }

  frame(r: DetectionResult, width: number, height: number): void {
    if (!this.state.recording) return;
    const size = `${width}x${height}`;
    if (size !== this.frameSize) this.write({ type: "camera", width, height });
    this.frameSize = size;
    this.write({
      type: "frame",
      ms: Math.round(r.totalMs),
      board: r.boardFound,
      tips: r.darts.map((d) => [round(d.boardX, 1), round(d.boardY, 1), d.segment, round(d.confidence, 3)]),
    });
  }

  sent(c: QueuedCommand): void {
    if (c.type !== "throw" && c.type !== "takeout") return;
    const { op, expect, view } = c;
    this.write({
      type: "sent",
      what: c.type,
      op,
      ...(c.type === "throw" && { dart: c.dart, source: c.source }),
      ...(view && { visit: view.visit, nth: view.dart, seq: view.seq }),
      turn: expect?.turn,
      darts: expect?.darts,
    });
  }

  received(m: ServerMessage): void {
    if (m.type === "ack") this.write({ type: "answer", op: m.op, result: m.result });
    else if (m.type === "error") this.write({ type: "refused", op: m.id, code: m.code });
    else if (m.type === "state") {
      const command = m.cause?.command;
      const turn = m.game?.turns.at(-1);
      this.write({
        type: "state",
        seq: m.seq,
        ...(m.game && {
          game: m.game.id,
          turn: m.game.summary.turnIndex,
          player: m.game.summary.currentPlayer,
          darts: Array.isArray(turn) ? turn.map((d) => d.segment) : turn,
        }),
        // A new game's settings hold the player names.
        ...(command && { cause: command.type === "game.start" ? { type: command.type } : command }),
        by: m.cause?.by.role,
      });
    }
  }

  /** Stores what is still in memory. */
  store(): Promise<void> {
    const text = this.lines.join("");
    this.lines = [];
    this.length = 0;
    this.storedAt = this.now();
    if (text) {
      this.work = this.work.then(async () => {
        try {
          this.stored.push({ id: await this.pieces.add(text), size: text.length });
          let size = this.stored.reduce((sum, p) => sum + p.size, 0);
          const old: number[] = [];
          while (size > this.maxBytes && this.stored.length > 1) {
            const first = this.stored.shift()!;
            old.push(first.id);
            size -= first.size;
          }
          if (old.length) await this.pieces.remove(old);
          this.update({ full: this.state.full || old.length > 0 });
        } catch {
          this.lines = [];
          this.length = 0;
          this.update({ recording: false, problem: "Recording stopped: this phone can't store the log." });
        }
      });
    }
    return this.work;
  }

  async file(): Promise<Blob> {
    await this.store();
    return new Blob(await this.pieces.read(), { type: "application/x-ndjson" });
  }

  async clear(): Promise<void> {
    await this.store();
    await this.pieces.remove(this.stored.map((p) => p.id));
    this.stored = [];
    this.update({ full: false });
  }

  private write(entry: Record<string, unknown>): void {
    if (!this.state.recording) return;
    const t = this.now();
    const line = JSON.stringify({ t, ...entry }) + "\n";
    this.lines.push(line);
    this.length += line.length;
    if (this.length >= PIECE_BYTES || t - this.storedAt >= STORE_EVERY_MS) void this.store();
  }

  private update(next: Partial<LogState>): void {
    this.state = { ...this.state, ...next, size: this.stored.reduce((sum, p) => sum + p.size, 0) };
    for (const listener of this.listeners) listener();
  }
}

/**
 * The log's pieces in this browser's IndexedDB. Opened at the first use. A piece's key is its number and its size, so
 * the size of the whole log is known without reading it.
 */
export function storedPieces(): Pieces {
  const STORE = "pieces";
  const done = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("IndexedDB failed"));
    });
  let db: Promise<IDBDatabase> | null = null;
  const open = () => {
    db ??= new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open("knurl-camera-log", 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      resolve(done(r));
    });
    // Let the next use try again.
    db.catch(() => (db = null));
    return db;
  };
  const run = async <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
    const tx = (await open()).transaction(STORE, mode);
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      // A full disk shows up here, after the request itself went well.
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("IndexedDB failed"));
    });
    const [result] = await Promise.all([work(tx.objectStore(STORE)), finished]);
    return result;
  };
  const keys = async (s: IDBObjectStore) => (await done(s.getAllKeys())) as [number, number][];
  return {
    add: (text) =>
      run("readwrite", async (s) => {
        const last = (await keys(s)).at(-1)?.[0] ?? 0;
        await done(s.add(text, [last + 1, text.length]));
        return last + 1;
      }),
    list: () => run("readonly", async (s) => (await keys(s)).map(([id, size]) => ({ id, size }))),
    remove: (ids) =>
      run("readwrite", async (s) => {
        const gone = (await keys(s)).filter(([id]) => ids.includes(id));
        await Promise.all(gone.map((key) => done(s.delete(key))));
      }),
    read: () => run("readonly", (s) => done(s.getAll() as IDBRequest<string[]>)),
  };
}
