import type { DetectionResult } from "@knurl/detector-onnx";
import type { GameCommand, ServerMessage } from "@knurl/protocol";
import { MODEL_SOURCE } from "./cameraModel";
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

/** Storing takes milliseconds. Longer than this and the storage may never answer. */
export const STORE_LIMIT_MS = 10_000;
/** For what a person waits for. Reading a full log can take a while on an old phone. */
const ANSWER_LIMIT_MS = 30_000;
const NO_ANSWER =
  "Recording stopped: this phone's storage doesn't respond. Recording goes on by itself when it does. If this stays, reload the page.";
/** For someone who had already stopped recording, or deleted the log. */
const NO_ANSWER_STOPPED = "This phone's storage doesn't respond. If this stays, reload the page.";

const inTime = <T>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("The storage doesn't respond")), ANSWER_LIMIT_MS);
    work.then(resolve, reject).finally(() => clearTimeout(late));
  });

const round = (n: number, digits: number) => Number(n.toFixed(digits));

type Dart = Extract<GameCommand, { type: "throw" }>["dart"];
const dartOf = ({ segment, x, y, confidence }: Dart) => ({ segment, x, y, confidence });
/** Other detectors choose their own name, so it can be anything. */
const sourceOf = (source: string | undefined) =>
  source === undefined || source === "manual" || source === MODEL_SOURCE ? source : "other";

const visitOf = (v: Extract<GameCommand, { type: "visit" }>["visit"] | undefined) =>
  v && { total: v.total, darts: v.darts, bust: v.bust };
/** The same number for the same id, counting from 1. */
const numberOf = (numbers: Map<string, number>, id: string): number => {
  if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
  return numbers.get(id)!;
};

/**
 * What the camera model saw and what this phone sent, so a mistake can be looked up afterwards. Only while the
 * player records, and only on this phone: it leaves it as a file the player saves. One JSON object per line; see
 * docs/camera-log.md. People share these files, so no pictures, names or room code, and no id of a game, a command, a
 * camera or a person: with one, somebody could look up the rest. Write each field by name; never copy a message or a
 * part of it, which may hold more than you expect.
 */
export class CameraLog {
  private state: LogState = { recording: false, size: 0, full: false, problem: null };
  private readonly listeners = new Set<() => void>();
  private lines: string[] = [];
  private length = 0;
  private storedAt = 0;
  private stored: { id: number; size: number }[] = [];
  private frameSize = "";
  private about: Record<string, unknown> = {};
  /** Recording stopped only because the storage didn't answer. */
  private goOn = false;
  /** The games and the commands of this phone since recording started, which the log calls 1, 2, 3 and so on. */
  private games = new Map<string, number>();
  private ops = new Map<string, number>();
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
    this.about = about;
    this.goOn = false;
    this.storedAt = this.now();
    this.frameSize = "";
    this.games = new Map();
    this.ops = new Map();
    this.update({ recording: true, problem: null });
    this.write({ type: "start", format: 2, ...about });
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
    if (!this.state.recording || (c.type !== "throw" && c.type !== "takeout")) return;
    const { op, expect, view } = c;
    this.write({
      type: "sent",
      what: c.type,
      op: numberOf(this.ops, op),
      ...(c.type === "throw" && { dart: dartOf(c.dart), source: sourceOf(c.source) }),
      ...(view && { visit: view.visit, nth: view.dart, seq: view.seq }),
      turn: expect?.turn,
      darts: expect?.darts,
    });
  }

  received(m: ServerMessage): void {
    if (!this.state.recording) return;
    if (m.type === "ack") this.write({ type: "answer", op: this.ops.get(m.op), result: m.result });
    else if (m.type === "error") this.write({ type: "refused", op: this.ops.get(m.id ?? ""), code: m.code });
    else if (m.type === "state") {
      const turn = m.game?.turns.at(-1);
      this.write({
        type: "state",
        seq: m.seq,
        ...(m.game && {
          game: numberOf(this.games, m.game.id),
          turn: m.game.summary.turnIndex,
          player: m.game.summary.currentPlayer,
          darts: Array.isArray(turn) ? turn.map((d) => d.segment) : visitOf(turn),
        }),
        cause: m.cause && this.cause(m.cause.command),
        by: m.cause?.by.role,
      });
    }
  }

  private cause(c: GameCommand): Record<string, unknown> {
    // Another phone's command has no number here.
    const queued = (q: Extract<GameCommand, { type: "throw" | "visit" | "takeout" }>) => ({
      op: this.ops.get(q.op ?? ""),
      expect: q.expect && { turn: q.expect.turn, darts: q.expect.darts },
    });
    switch (c.type) {
      case "throw":
        return { type: c.type, dart: dartOf(c.dart), source: sourceOf(c.source), ...queued(c) };
      case "visit":
        return { type: c.type, visit: visitOf(c.visit), ...queued(c) };
      case "takeout":
        return { type: c.type, ...queued(c) };
      case "correct":
        return { type: c.type, turn: c.turn, index: c.index, dart: dartOf(c.dart) };
      case "game.start":
      case "game.abandon":
      case "undo":
        return { type: c.type };
    }
  }

  /** Stores what is still in memory. */
  store(): Promise<void> {
    const text = this.lines.join("");
    this.lines = [];
    this.length = 0;
    this.storedAt = this.now();
    if (text) {
      const late = setTimeout(() => {
        this.goOn ||= this.state.recording;
        // Not recording, so what waits in memory doesn't grow.
        this.update({ recording: false, problem: this.goOn ? NO_ANSWER : NO_ANSWER_STOPPED });
      }, STORE_LIMIT_MS);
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
          if (this.goOn) this.start(this.about);
          else if (this.state.problem === NO_ANSWER_STOPPED) this.update({ problem: null });
        } catch {
          this.lines = [];
          this.length = 0;
          this.goOn = false;
          this.update({ recording: false, problem: "Recording stopped: this phone can't store the log." });
        } finally {
          clearTimeout(late);
        }
      });
    }
    return this.work;
  }

  /** Fails when the storage doesn't answer, so nobody waits for ever. */
  async file(): Promise<Blob> {
    const parts = await inTime(this.store().then(() => this.pieces.read()));
    return new Blob(parts, { type: "application/x-ndjson" });
  }

  /** Also ends the recording: after this nothing is stored until someone starts it again. */
  clear(): Promise<void> {
    this.goOn = false;
    this.lines = [];
    this.length = 0;
    this.update({
      recording: false,
      problem: this.state.problem === NO_ANSWER ? NO_ANSWER_STOPPED : this.state.problem,
    });
    return inTime(
      this.store().then(async () => {
        await this.pieces.remove(this.stored.map((p) => p.id));
        this.stored = [];
        this.update({ full: false });
      }),
    );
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
      // The first version put game ids in the log. A new name, because an open tab would hold up a new version.
      indexedDB.deleteDatabase("knurl-camera-log");
      const r = indexedDB.open("knurl-camera-log-2", 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      resolve(done(r));
    });
    // Let the next use try again.
    db.catch(() => (db = null));
    return db;
  };
  const once = async <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
    const tx = (await open()).transaction(STORE, mode);
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      // A full disk shows up here, after the request itself went well.
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("IndexedDB failed"));
    });
    const [result] = await Promise.all([work(tx.objectStore(STORE)), finished]);
    return result;
  };
  /** Safari can close the connection while the page is in the background. A second try gets a new one. */
  const run: typeof once = async (mode, work) => {
    const used = db;
    try {
      return await once(mode, work);
    } catch {
      if (db === used) db = null;
      used?.then((d) => d.close()).catch(() => undefined);
      return once(mode, work);
    }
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
