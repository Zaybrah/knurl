import type { DetectionResult } from "@knurl/detector-onnx";
import type { Cause, GameCommand, ServerMessage } from "@knurl/protocol";
import type { BoardPhone } from "@knurl/protocol/board-session";
import type { DetectorEvent, LeftOut, PhonePlace } from "@knurl/protocol/detector";
import type { LogLine } from "@knurl/protocol/training-log";
import { isComputer, type Segment } from "@knurl/rules";
import { browserStore, done } from "./browserStore";
import { MODEL_SOURCE } from "./cameraModel";
import type { Who, WhyWho } from "./counts/whoLooks";
import type { PictureSize } from "./cameraSize";
import type { Light } from "./light";
import type { Runs } from "./onnxRuntime";
import type { LostPage } from "./openNote";
import type { QueuedCommand } from "./pending";
import type { TwentyNote } from "./twenty";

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

/** What it says about this app when it begins. */
export type About = Pick<Extract<LogLine, { type: "start" }>, "version" | "model" | "inLine">;

/** What a camera log is made of. */
export type LogEvents = Pick<
  CameraLog,
  "lostPage" | "frame" | "who" | "twenty" | "saw" | "leftOut" | "told" | "light" | "sent" | "received"
>;

/** The same for the log that someone keeps on this phone, and for the one that goes to the server. */
export const bothLogs = (a: LogEvents, b: LogEvents | undefined): LogEvents => ({
  lostPage: (p) => (a.lostPage(p), b?.lostPage(p)),
  frame: (...e) => (a.frame(...e), b?.frame(...e)),
  who: (...e) => (a.who(...e), b?.who(...e)),
  twenty: (...e) => (a.twenty(...e), b?.twenty(...e)),
  saw: (...e) => (a.saw(...e), b?.saw(...e)),
  leftOut: (e) => (a.leftOut(e), b?.leftOut(e)),
  told: (...e) => (a.told(...e), b?.told(...e)),
  light: (...e) => (a.light(...e), b?.light(...e)),
  sent: (...e) => (a.sent(...e), b?.sent(...e)),
  received: (m) => (a.received(m), b?.received(m)),
});

export interface LogState {
  recording: boolean;
  /** It records by itself, because this phone sends its log to the server. Nobody has to look after it. */
  quiet: boolean;
  /** What is stored, in bytes. */
  size: number;
  /** At the size limit: each new part replaces the oldest one. */
  full: boolean;
  problem: string | null;
}

/** About 2 to 4 hours at 10 frames a second: a board with a lot of print takes more. */
export const MAX_LOG_BYTES = 20_000_000;
const PIECE_BYTES = 32_000;
/** The board has moved in the picture: a part of its shorter side. The model's points tremble by less than this. */
const MOVED = 0.01;
/** After this much log it says again what the camera's picture is and where the board is: the oldest parts can be gone. */
const SAY_AGAIN_BYTES = 32_000;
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

/** One kind of line, as the server keeps it. */
type LineOf<Type extends LogLine["type"]> = Extract<LogLine, { type: Type }>;
/**
 * A line without any field that the server doesn't know: it would throw that away, and nobody would notice. This also sees
 * a field that comes in with a condition. What is inside a field has its own type below.
 */
type Listed<Line extends { type: LogLine["type"] }> = Omit<LineOf<Line["type"]>, "t"> &
  Record<Exclude<keyof Line, keyof LineOf<Line["type"]>>, never>;
type LoggedCause = NonNullable<LineOf<"state">["cause"]>;
type LoggedDart = NonNullable<LineOf<"sent">["dart"]>;
type LoggedTip = LineOf<"frame">["tips"][number];

const round = (n: number, digits: number) => Number(n.toFixed(digits));

type Dart = Extract<GameCommand, { type: "throw" }>["dart"];
const dartOf = ({ segment, x, y, confidence }: Dart): LoggedDart => ({ segment, x, y, confidence });
/** Other detectors choose their own name, so it can be anything. */
const sourceOf = (source: string | undefined) =>
  source === undefined || source === "manual" || source === MODEL_SOURCE ? source : "other";

type Visit = Extract<GameCommand, { type: "visit" }>["visit"];
const visitOf = ({ total, darts, bust }: Visit): Visit => ({ total, darts, bust });
/** The same number for the same id, counting from 1. */
const numberOf = (numbers: Map<string, number>, id: string): number => {
  if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
  return numbers.get(id)!;
};

/**
 * The last check of the 20, and what people said after it. The camera is mostly sure of the 20 before anything is written
 * down, and stays so for many games. So each log begins with it.
 */
export class LastCheck {
  private notes: { note: TwentyNote; at: number }[] = [];

  heard(note: TwentyNote, at: number): void {
    // It only moved along.
    if ("mm" in note && !("agrees" in note) && !note.sagged) return;
    const isCheck = "agrees" in note || "none" in note;
    this.notes = [...(isCheck ? [] : this.notes.slice(-4)), { note, at }];
  }
  all(): readonly { note: TwentyNote; at: number }[] {
    return this.notes;
  }
  forget(): void {
    this.notes = [];
  }
}

/**
 * What the camera model saw and what this phone sent, so a mistake can be looked up afterwards. Only while the
 * player records, and only on this phone: it leaves it as a file the player saves. One JSON object per line; see
 * docs/camera-log.md. People share these files, so no pictures, names or room code, and no id of a game, a command, a
 * camera or a person: with one, somebody could look up the rest. Write each field by name; never copy a message or a
 * part of it, which may hold more than you expect.
 */
export class CameraLog {
  private state: LogState = { recording: false, quiet: false, size: 0, full: false, problem: null };
  private readonly listeners = new Set<() => void>();
  private lines: string[] = [];
  private length = 0;
  private storedAt = 0;
  private stored: { id: number; size: number }[] = [];
  /** The size of its picture and what runs the model, as last written. */
  private camera = "";
  /** Where the board is in the picture, as last written. */
  private board: { x: number; y: number }[] = [];
  /** Where the phone is, as last written. Absent: not since the last `camera`. */
  private phone: PhonePlace | null | undefined;
  /** How much was written since then. */
  private sinceCamera = 0;
  private about: About = {};
  /** The page before this one, until it is written down: recording can begin later. */
  private lost: LostPage | null = null;
  /** Recording stopped only because the storage didn't answer. */
  private goOn = false;
  /** The games and the commands of this phone since recording started, which the log calls 1, 2, 3 and so on. */
  private games = new Map<string, number>();
  /** Where this phone is, in a match between two homes. */
  private myBoard: number | undefined;
  private ops = new Map<string, number>();
  /** Everything that touches the pieces, one after another. */
  private work: Promise<void>;

  constructor(
    private readonly pieces: Pieces,
    private readonly now: () => number = Date.now,
    private readonly maxBytes = MAX_LOG_BYTES,
    private readonly piece = { bytes: PIECE_BYTES, everyMs: STORE_EVERY_MS },
    private readonly lastCheck = new LastCheck(),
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

  start(about: About, quiet = false): void {
    if (this.state.recording) return;
    this.about = about;
    this.goOn = false;
    this.storedAt = this.now();
    this.camera = "";
    this.games = new Map();
    this.ops = new Map();
    this.update({ recording: true, quiet, problem: null });
    this.write({ type: "start", format: 2, ...about });
    this.writeLost();
    for (const { note, at } of this.lastCheck.all())
      this.writeTwenty(note, { ago: Math.max(0, Math.round(this.now() - at)) });
  }

  stop(): Promise<void> {
    this.write({ type: "stop" });
    this.update({ recording: false, quiet: false });
    return this.store();
  }

  /**
   * What kind of phone it is. Not one of LogEvents: it's only for the log that goes to the server, because people share the
   * one that they record.
   */
  device(kind: BoardPhone): void {
    this.write({ type: "device", ...kind });
  }

  /** The last camera page ended without a goodbye. Written once. */
  lostPage(page: LostPage): void {
    this.lost = page;
    this.writeLost();
  }

  private writeLost(): void {
    if (!this.lost || !this.state.recording) return;
    const { after, doing, looks, ago, soon } = this.lost;
    this.lost = null;
    this.write({ type: "lost", after: Math.round(after), doing, looks, ago: Math.round(ago), soon });
  }

  /**
   * `sizes`: what the camera says about its picture. Only asked when it is written down. `anew`: ONNX Runtime broke, and
   * was loaded anew. `runs`: which build of it, and how late the browser hears from the graphics chip. `phone`: where the phone is, the same object for as long as that stays so.
   */
  frame(
    r: DetectionResult,
    width: number,
    height: number,
    sizes: () => { now: PictureSize | null; most: PictureSize | null } = () => ({ now: null, most: null }),
    anew = false,
    runs?: Runs & { chip?: LineOf<"camera">["chip"] },
    phone?: PhonePlace | null,
  ): void {
    if (!this.state.recording) return;
    // The model has no other ones.
    const backend = r.backend as LineOf<"camera">["backend"];
    const { build, instead, why, chip } = runs ?? {};
    const camera = `${width}x${height} ${backend} ${anew} ${build} ${why} ${chip}`;
    if (camera !== this.camera || this.sinceCamera >= SAY_AGAIN_BYTES) {
      const { now, most } = sizes();
      const largest = most && { maxWidth: most.width, maxHeight: most.height, maxFps: most.fps };
      this.write({
        type: "camera",
        width,
        height,
        fps: now?.fps,
        ...largest,
        backend,
        ...(anew && { anew }),
        build,
        instead,
        why,
        chip,
      });
      this.board = [];
      this.phone = undefined;
      this.sinceCamera = 0;
    }
    this.camera = camera;
    const moved = ({ x, y }: { x: number; y: number }, i: number) => {
      const from = this.board[i];
      return !from || Math.hypot(x - from.x, y - from.y) > MOVED * Math.min(width, height);
    };
    if (r.boardFound && r.calibration.some(moved)) {
      this.board = r.calibration.map(({ x, y }) => ({ x, y }));
      this.write({
        type: "board",
        points: this.board.map((p): [number, number] => [Math.round(p.x), Math.round(p.y)]),
      });
    }
    // Before the look itself, so that whoever plays it back knows it in time.
    if (phone !== undefined && phone !== this.phone) {
      this.phone = phone;
      this.write({ type: "phone", ...(phone && { at: [phone.x, phone.y, phone.z] as [number, number, number] }) });
    }
    const tips = (darts: DetectionResult["darts"]) =>
      darts.map((d): LoggedTip => [round(d.boardX, 1), round(d.boardY, 1), d.segment, round(d.confidence, 3)]);
    const { copy, picture, network, points } = r.times ?? {};
    const parts = [copy, picture, network, points].map((ms) => Math.round(ms ?? 0)) as [number, number, number, number];
    const far = r.far!;
    this.write({
      type: "frame",
      ms: Math.round(r.totalMs),
      ...(r.times && { parts }),
      ...(r.far && {
        far: [far.make, far.send, far.open, far.look].map(Math.round) as [number, number, number, number],
      }),
      board: r.boardFound,
      tips: tips(r.darts),
      ...(r.others.length > 0 && { others: tips(r.others) }),
    });
  }

  /** Who looks at the pictures from now on: this phone, or a computer that looks for it. */
  who(by: Who, why: WhyWho): void {
    this.write({ type: "who", by, why });
  }

  light({ light, dark, noise }: Omit<Light, "black">): void {
    this.write({ type: "light", light: round(light, 1), dark: round(dark, 1), noise: round(noise, 1) });
  }

  /** Whether the camera is sure which number is the 20: what a check found, or that someone said so. */
  twenty(n: TwentyNote): void {
    this.lastCheck.heard(n, this.now());
    this.writeTwenty(n);
  }

  /** `before`: how long before this log began. */
  private writeTwenty(n: TwentyNote, before: { ago?: number } = {}): void {
    if (!this.state.recording) return;
    const slant = round(n.slant, 1);
    if ("said" in n) return this.write({ type: "twenty", what: n.said === "20" ? "said" : n.said, slant, ...before });
    if ("none" in n) return this.write({ type: "twenty", what: "none", slant, why: n.none, ...before });
    if (!("agrees" in n))
      return this.write({
        ...{ type: "twenty", what: n.sagged ? "sagged" : "follows", slant, mm: round(n.mm, 1) },
        ...before,
      });
    const { agrees, why, counts, kept, beside, mm, ms, loadMs, on } = n;
    this.write({
      ...{ type: "twenty", what: "check", slant, turned: n.turned.map((t) => t && round(t, 1)) },
      ...(n.sure.length > 0 && { sure: n.sure.map((s) => s && round(s, 2)) }),
      ...{ agrees, ...(why && { why }), counts, ...(kept && { kept }), ...(beside && { beside }) },
      ...(mm !== undefined && { mm: round(mm, 1) }),
      ...(ms !== undefined && { ms }),
      ...(loadMs !== undefined && { loadMs }),
      ...(on !== undefined && { on }),
      ...before,
    });
  }

  /** What the camera made of it, also when nothing is sent: why a turn ended by itself, or didn't. */
  saw(e: DetectorEvent, counts: boolean): void {
    if (!this.state.recording || e.type === "status") return;
    this.write({
      type: "saw",
      what: e.type,
      ...(e.type === "dart" && {
        segment: e.dart.segment as Segment,
        confidence: e.dart.confidence,
        newVisit: e.newVisit,
      }),
      ...(e.type === "takeout" && { covered: e.covered }),
      ...(e.type === "unsure" && { unsure: e.unsure, goneFor: e.goneFor }),
      ...(e.type === "aside" && { aside: e.aside }),
      counts,
    });
  }

  /** The frames have every tip that the model gave. This says which of them didn't count, and because of which one. */
  leftOut({ dart, instead, inLine }: LeftOut): void {
    const rounded = ({ segment, x, y, confidence }: LeftOut["dart"]): LoggedDart => ({
      segment: segment as Segment,
      ...{ x: round(x, 1), y: round(y, 1), confidence: round(confidence, 3) },
    });
    this.write({
      ...{ type: "left-out", dart: rounded(dart) },
      ...(instead && { instead: rounded(instead) }),
      ...(inLine && { inLine }),
    });
  }

  /** What the page told the camera's own count, so that somebody can play this back as the page did. */
  told(what: LineOf<"told">["what"], { early = false, landing = false } = {}): void {
    this.write({ type: "told", what, ...(early && { early }), ...(landing && { landing }) });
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
    // Also when it doesn't record: that can begin at any moment.
    if (m.type === "welcome") this.myBoard = m.board;
    if (!this.state.recording) return;
    if (m.type === "ack") this.write({ type: "answer", op: this.ops.get(m.op), result: m.result });
    else if (m.type === "error") this.write({ type: "refused", op: this.ops.get(m.id ?? ""), code: m.code });
    else if (m.type === "state") {
      const turn = m.game?.turns.at(-1);
      const upAt = m.game?.config.boards?.[m.game.summary.currentPlayer];
      // Nobody at the other home agreed to anything: not to its darts in here, nor to what people do there.
      const isElsewhere = upAt !== undefined && upAt !== this.myBoard;
      const cause = m.game?.config.boards && m.cause?.by.board !== this.myBoard ? undefined : m.cause;
      this.write({
        type: "state",
        seq: m.seq,
        ...(m.game && {
          game: numberOf(this.games, m.game.id),
          turn: m.game.summary.turnIndex,
          player: m.game.summary.currentPlayer,
          ...(isElsewhere
            ? { elsewhere: true }
            : { darts: Array.isArray(turn) ? turn.map((d) => d.segment) : turn && visitOf(turn) }),
          // Whoever reads this would take its darts for some that the camera missed.
          ...(isComputer(m.game.config, m.game.summary.currentPlayer) && { computer: true }),
        }),
        fourthDart: m.fourthDart,
        dartsOut: m.dartsOut,
        cause: cause && this.cause(cause.command),
        noDart: cause?.noDart && dartOf(cause.noDart),
        by: cause?.by.role,
      });
    }
  }

  private cause(c: Cause): LoggedCause {
    // Another phone's command has no number here.
    const queued = (
      q: Extract<GameCommand, { type: "throw" | "visit" | "takeout" }>,
    ): Pick<Extract<LoggedCause, { type: "takeout" }>, "op" | "expect"> => ({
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
          if (this.goOn) this.start(this.about, this.state.quiet);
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

  /** Throws away what isn't stored yet. */
  forget(): void {
    this.lines = [];
    this.length = 0;
  }

  /** Fails when the storage doesn't answer, so nobody waits for ever. */
  async file(): Promise<Blob> {
    const parts = await inTime(this.store().then(() => this.pieces.read()));
    return new Blob(parts, { type: "application/x-ndjson" });
  }

  /** Also ends the recording: after this nothing is stored until someone starts it again. */
  clear(): Promise<void> {
    this.goOn = false;
    this.forget();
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

  private write<Line extends { type: LogLine["type"] }>(entry: Line & Listed<Line>): void {
    if (!this.state.recording) return;
    const t = this.now();
    const line = JSON.stringify({ t, ...entry }) + "\n";
    this.lines.push(line);
    this.length += line.length;
    this.sinceCamera += line.length;
    if (this.length >= this.piece.bytes || t - this.storedAt >= this.piece.everyMs) void this.store();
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
  // The first version put game ids in the log. A new name, because an open tab would hold up a new version.
  const run = browserStore("knurl-camera-log-2", "pieces", () => indexedDB.deleteDatabase("knurl-camera-log"));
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
