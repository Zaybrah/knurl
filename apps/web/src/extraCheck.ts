import type { RunModel } from "@knurl/detector-onnx";
import manifest from "@knurl/detector-onnx/check-20.json";
import { NoSuchModel } from "./modelFiles";
import type { Build } from "./onnxRuntime";

export const CHECK_URL = `/models/${manifest.file}`;

/** So long it may take to download and start, before it counts as failed. The page asks long before that. */
const START_MS = 120_000;
/** One look takes a few seconds on the slowest phones. */
const LOOK_MS = 20_000;
/** While it isn't used for this long it is closed. A question that stands is checked again every 3 seconds at first. */
const IDLE_MS = 10_000;
/** After it failed it tries again, but not for ever: it can be what makes the phone run out of memory. */
const AGAIN_MS = 30_000;
const TRIES = 3;

/**
 * Why there is no extra check of the 20, for as long as that is so. "failed": it tries again by itself, and "gave-up": it
 * doesn't any more. "missing": this server doesn't have the model. "off": the page closed during it, on this phone.
 */
export type CheckProblem = "failed" | "gave-up" | "missing" | "off";

/**
 * A browser that runs out of memory closes the page without a word, and may open it again. Then it would do the same once
 * more. So a note is kept while the check can be the cause, and when that is still there at the next start, it is off.
 * It says in which build of ONNX Runtime that was: another one needs another amount of memory, so there it is tried once.
 */
const KEY = "knurl.check20";
/** From before there was more than one build, when it said nothing else. */
const ASYNCIFY = "busy";
const nameOf = (build: Build) => (build === "asyncify" ? ASYNCIFY : build);
const note = {
  names(): string[] {
    try {
      return (localStorage.getItem(KEY) ?? "").split(" ").filter(Boolean);
    } catch {
      return [];
    }
  },
  isThere(build: Build): boolean {
    return this.names().includes(nameOf(build));
  },
  /** Returns whether it is there now. */
  set(build: Build, on: boolean): boolean {
    const others = this.names().filter((name) => name !== nameOf(build));
    const names = on ? [...others, nameOf(build)] : others;
    try {
      if (names.length > 0) localStorage.setItem(KEY, names.join(" "));
      else localStorage.removeItem(KEY);
    } catch {
      return false;
    }
    return this.isThere(build);
  },
};

export type Backend = "webgpu" | "wasm";
/** The model, once it is loaded. */
export interface CheckModel {
  /** What runs it. */
  on: Backend;
  run: RunModel;
  /** Gives its memory back. Not while it runs. */
  release: () => Promise<void>;
}
/** From when it starts to load until it is closed. */
interface Round {
  build: Build;
  over: boolean;
  model: CheckModel | null;
  /** What it does now, or did last. Never fails. */
  work: Promise<unknown>;
  /** For whoever waits for a look. */
  stop: ((e: Error) => void) | null;
}

/**
 * The second model, that says whether the 20 that the first one found is the real one (see secondOpinion in
 * detector-onnx). It is only there for the check: closed as soon as the camera is sure. Without it nothing is approved.
 */
export class ExtraCheck {
  /** How long it took to load, and what runs it. Null while it isn't there. */
  loaded: { ms: number; on: Backend } | null = null;
  private problem: CheckProblem | null = null;
  private readonly listeners = new Set<() => void>();
  private round: Round | null = null;
  /** One that was closed still has to give its memory back. */
  private leaving: Round | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private failedAt = -Infinity;
  /** The build that `problem` is about, as far as the note goes. */
  private noted: Build | null = null;

  constructor(
    private readonly load: (on: Backend) => Promise<CheckModel>,
    private readonly failed: (e: unknown) => void,
    /** Which build of ONNX Runtime runs now. */
    private readonly build: () => Build = () => "asyncify",
  ) {
    this.readNote();
  }

  /**
   * Whether it is off in the build that runs now. Once for each build: after that the note is this page's own, or that of
   * another tab.
   */
  readNote(): void {
    const build = this.build();
    if (build === this.noted) return;
    this.noted = build;
    if (this.problem === null || this.problem === "off") this.says(note.isThere(build) ? "off" : null);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): CheckProblem | null => this.problem;

  get ready(): boolean {
    return this.loaded !== null;
  }

  get isLoading(): boolean {
    return this.round !== null && this.loaded === null;
  }

  /** Loads it, unless it is there or can't be used now. `on`: what runs the first model. */
  prepare(on: Backend): void {
    // A browser often closes a page that nobody sees, and the note would blame the check for that.
    if (document.visibilityState === "hidden") return;
    this.readNote();
    if (this.round || this.leaving || (this.problem !== null && this.problem !== "failed")) return;
    if (performance.now() - this.failedAt < AGAIN_MS) return;
    // Without the note a phone could close the page again and again.
    const build = this.build();
    if (!note.set(build, true)) return this.says("gave-up");
    const from = performance.now();
    const round: Round = { build, over: false, model: null, work: Promise.resolve(), stop: null };
    this.round = round;
    this.within(START_MS, () => this.fails(new Error("it didn't start")));
    round.work = this.load(on).then(
      (model) => {
        round.model = model;
        if (round.over) return;
        this.loaded = { ms: Math.round(performance.now() - from), on: model.on };
        this.within(IDLE_MS, () => this.close());
      },
      (e: unknown) => !round.over && this.fails(e),
    );
  }

  /** One look. Fails when it is closed meanwhile. */
  readonly run: RunModel = (input) =>
    new Promise((resolve, reject) => {
      const { round } = this;
      if (!round?.model) return reject(new Error("closed"));
      round.stop = reject;
      this.within(LOOK_MS, () => this.fails(new Error("it doesn't answer")));
      round.work = round.model.run(input).then(
        (out) => {
          round.stop = null;
          this.within(IDLE_MS, () => this.close());
          resolve(out);
        },
        (e: unknown) => !round.over && this.fails(e),
      );
    });

  /** It did a whole check, whatever that said. */
  worked(): void {
    this.failures = 0;
    this.says(null);
  }

  /** Someone wants to try it once more on this phone. */
  tryAgain(): void {
    note.set(this.build(), false);
    this.says(null);
  }

  /** Gives its memory back. Also when the page is put away: a browser can close it then for other reasons. */
  close(): void {
    const { round } = this;
    if (!round) return;
    clearTimeout(this.timer);
    round.over = true;
    this.round = this.loaded = null;
    round.stop?.(new Error("closed"));
    // Now, because the page itself may go.
    note.set(round.build, false);
    // It can't be stopped halfway. Until it is gone no other one is loaded.
    this.leaving = round;
    void round.work
      .then(() => round.model?.release())
      .catch((e: unknown) => this.failed(e))
      .then(() => {
        if (this.leaving === round) this.leaving = null;
      });
  }

  /**
   * ONNX Runtime broke and was loaded anew. What still ran in the old one may never end. When this model had failed there it
   * can be the cause, and it would break the new one too: then the camera can't count at all.
   */
  runtimeIsAnew(): void {
    this.close();
    this.leaving = null;
    if (this.failures > 0) this.says("gave-up");
  }

  private fails(e: unknown): void {
    this.close();
    this.failedAt = performance.now();
    if (e instanceof NoSuchModel) return this.says("missing");
    this.says(++this.failures >= TRIES ? "gave-up" : "failed");
    this.failed(e);
  }

  private within(ms: number, then: () => void): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(then, ms);
  }

  private says(problem: CheckProblem | null): void {
    if (problem === this.problem) return;
    this.problem = problem;
    for (const listener of this.listeners) listener();
  }
}
