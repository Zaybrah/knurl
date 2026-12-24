import type * as Ort from "onnxruntime-web";
import type { Answer, Ask } from "./modelWorker";

/**
 * So long without a word, while something was asked, and the worker is gone. It says that it is there every second,
 * except while it is busy: with a look, which takes a few seconds at most, or with starting the model and the first look,
 * for which the browser still has to prepare a lot.
 */
const SILENT_S = { start: 20, look: 8 };

/**
 * An answer that comes this late is about another moment: the phone was locked, for example. In the page there was none,
 * because it stands still together with the model.
 */
const LATE_MS = 8000;

/** There is no answer about this picture that still counts. The next look works. */
export class LookLost extends Error {}

/** The parts of a Worker that are used here. */
export interface WorkerLike {
  postMessage(ask: Ask): void;
  terminate(): void;
  onmessage: ((e: { data: Answer }) => void) | null;
  onerror: ((e: { message?: string; preventDefault?: () => void }) => void) | null;
  onmessageerror: (() => void) | null;
}

type AskOf<T extends Ask["type"]> = Omit<Extract<Ask, { type: T }>, "id">;
type Out = Record<string, Float32Array> | undefined;

/** One worker, for as long as it answers. The first thing that goes wrong ends it. */
class ModelWorker {
  private readonly waits = new Map<number, { resolve: (out: Out) => void; reject: (e: Error) => void }>();
  private asked = 0;
  private silent = 0;
  private limit = 0;
  private over: Error | null = null;
  // Counted, and not one long timer: that would be over at once after the phone was locked for a while.
  private readonly timer = setInterval(() => {
    if (this.waits.size === 0) this.silent = 0;
    else if (++this.silent >= this.limit) this.end(new Error("it doesn't answer"));
  }, 1000);

  constructor(private readonly worker: WorkerLike) {
    worker.onmessage = ({ data }) => {
      this.silent = 0;
      if (data.type === "beat") return;
      if (data.type === "failed") return this.end(new Error(data.error));
      this.waits.get(data.id)?.resolve(data.out);
      this.waits.delete(data.id);
    };
    worker.onerror = (e) => {
      // Or it is reported a second time, as an error of the page.
      e.preventDefault?.();
      this.end(new Error(e.message || "it stopped, or its file didn't load"));
    };
    worker.onmessageerror = () => this.end(new Error("its answer can't be read"));
  }

  ask(ask: AskOf<"start"> | AskOf<"run">): Promise<Out> {
    return new Promise((resolve, reject) => {
      if (this.over) return reject(this.over);
      const id = ++this.asked;
      if (this.waits.size === 0) this.silent = 0;
      this.limit = id <= 2 ? SILENT_S.start : SILENT_S.look;
      this.waits.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...ask });
    });
  }

  end(why: Error): void {
    if (this.over) return;
    this.over = why;
    clearInterval(this.timer);
    this.worker.terminate();
    for (const { reject } of this.waits.values()) reject(why);
    this.waits.clear();
  }
}

export interface ModelInWorker {
  /** For the detector: as ONNX Runtime itself, except that WASM runs in a worker. */
  ort: typeof Ort;
  /** What runs WASM now. */
  where(): "wasm" | "wasm-worker";
  dispose(): void;
}

/**
 * Without WebGPU a look keeps the page busy for as long as it takes. In a worker it doesn't. When the worker can't
 * start, stops or no longer answers, the page does it itself from then on, as it did before there was a worker. The
 * picture that was asked about is too old by then. `failed` hears it, once.
 */
export function wasmInWorker(
  ort: typeof Ort,
  o: { makeWorker: () => WorkerLike; readModel: () => Promise<Uint8Array>; ort: string; wasm: string },
  failed: (step: string, e: unknown) => void,
): ModelInWorker {
  let worker: ModelWorker | null = null;
  let disposed = false;
  const inPage = (model: Uint8Array, options: Ort.InferenceSession.SessionOptions) =>
    ort.InferenceSession.create(model, options);
  const inWorker = async (model: Uint8Array, options: Ort.InferenceSession.SessionOptions) => {
    let started: ModelWorker | null = null;
    try {
      started = new ModelWorker(o.makeWorker());
      worker = started;
      // A copy: when this fails, the page needs the model itself.
      await started.ask({ type: "start", ort: o.ort, wasm: o.wasm, model });
    } catch (e) {
      started?.end(new Error("not used"));
      worker = null;
      if (disposed) throw e;
      // When the page can't do it either, the model is wrong, and that has a report of its own.
      const session = await inPage(model, options);
      failed("starting the model in a worker", e);
      return session;
    }
    let page: Promise<Ort.InferenceSession> | null = null;
    const here = () =>
      (page ??= o
        .readModel()
        .then((again) => inPage(again, options))
        .catch((e: unknown) => {
          page = null;
          throw e;
        }));
    const run = async (feeds: Record<string, Ort.Tensor>) => {
      const now = worker;
      if (now) {
        try {
          const { data, dims } = feeds.image!;
          const asked = Date.now();
          const out = await now.ask({ type: "run", input: data as Float32Array, dims: [...dims] });
          if (Date.now() - asked > LATE_MS) throw new LookLost();
          return Object.fromEntries(
            Object.entries(out!).map(([name, values]) => [name, { getData: () => Promise.resolve(values) }]),
          );
        } catch (e) {
          if (e instanceof LookLost) throw e;
          now.end(new Error("not used"));
          if (disposed) throw e;
          if (worker === now) failed("running the model in a worker", e);
          worker = null;
          await here();
          throw new LookLost();
        }
      }
      return (await here()).run(feeds);
    };
    return { run, release: async () => void (await page?.then((s) => s.release())) } as unknown as Ort.InferenceSession;
  };
  return {
    ort: {
      ...ort,
      InferenceSession: {
        create: (model: Uint8Array, options: Ort.InferenceSession.SessionOptions) =>
          options.executionProviders?.[0] === "wasm" ? inWorker(model, options) : inPage(model, options),
      },
    } as unknown as typeof Ort,
    where: () => (worker ? "wasm-worker" : "wasm"),
    dispose: () => {
      disposed = true;
      worker?.end(new Error("the camera page was closed"));
      worker = null;
    },
  };
}
