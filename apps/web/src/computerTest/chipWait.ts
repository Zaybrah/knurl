/** What this needs of a GPUDevice. */
export interface Chip {
  queue: { submit: (orders: never[]) => void; onSubmittedWorkDone: () => Promise<unknown> };
}

/**
 * How long it takes before the page hears that the graphics chip is done, in ms. `helped`: that was late, and it's `then` with
 * the way around it. `late`: that doesn't help.
 */
export type Wait = { is: "ok" | "late"; ms: number } | { is: "helped"; ms: number; then: number };

/** A browser that answers at once takes at most 15. */
const LATE_MS = 40;
const EVERY_MS = 4;
/** Safari can stop the graphics chip without a word to the page. */
const NO_ANSWER_MS = 5000;
/** The camera counts nothing before this is measured. A browser that is late needs about 600 ms for it. */
const MEASURE_MS = 1000;

export interface Ticker {
  on: (isOn: boolean) => void;
  close: () => void;
}
/** Every few ms while it's on. From a worker, because a page that nobody sees only gets its own timers once a second. */
export function workerTicker(tick: () => void): Ticker {
  const code =
    "let t; onmessage = ({ data }) => { clearInterval(t); if (data) t = setInterval(() => postMessage(0), data); };";
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const worker = new Worker(url);
  worker.onmessage = tick;
  return {
    on: (isOn) => worker.postMessage(isOn ? EVERY_MS : 0),
    close: () => {
      worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Firefox before 164 only looks every 100 ms whether the graphics chip is done (bugzilla.mozilla.org/show_bug.cgi?id=1870699),
 * and one run of the model waits for that twice. It also looks at each order that the chip gets, so an empty one while the
 * model runs makes it answer at once. This measures whether the browser is late, whatever its name, and whether that helps.
 * In a browser that isn't late it does nothing after that.
 */
export class ChipWait {
  private running = 0;
  private stops: ReturnType<typeof setTimeout> | undefined;
  private constructor(
    readonly wait: Wait,
    private readonly ticker: Ticker | null,
  ) {}

  static async of(chip: Chip, makeTicker: (tick: () => void) => Ticker = workerTicker): Promise<ChipWait | null> {
    let ticker: Ticker | null = null;
    try {
      const until = performance.now() + MEASURE_MS;
      let ms = await fastest(chip, until);
      // A slow phone can still be busy with the start of the model.
      if (ms >= LATE_MS) ms = Math.min(ms, await fastest(chip, until));
      if (ms < LATE_MS) return new ChipWait({ is: "ok", ms }, null);
      ticker = makeTicker(() => chip.queue.submit([]));
      ticker.on(true);
      const then = await fastest(chip, until);
      ticker.on(false);
      if (then <= ms / 2) return new ChipWait({ is: "helped", ms, then }, ticker);
      ticker.close();
      return new ChipWait({ is: "late", ms }, null);
    } catch {
      // The model still runs without it.
      ticker?.close();
      return null;
    }
  }

  /** After a few seconds the orders stop: a chip that hasn't answered by then doesn't any more. */
  async during<T>(work: () => Promise<T>): Promise<T> {
    this.running++;
    this.orders(true);
    try {
      return await work();
    } finally {
      if (--this.running === 0) this.orders(false);
    }
  }
  close(): void {
    clearTimeout(this.stops);
    this.ticker?.close();
  }
  private orders(isOn: boolean): void {
    if (!this.ticker) return;
    clearTimeout(this.stops);
    this.ticker.on(isOn);
    if (isOn) this.stops = setTimeout(() => this.ticker?.on(false), NO_ANSWER_MS);
  }
}

/** What has the chip that the model runs on, in ONNX Runtime. */
export interface HasChip {
  env: { webgpu?: { device?: unknown } };
}
/** For the model that runs now. It can go on in another ONNX Runtime, which has the chip anew. */
export class ChipNow {
  private chip: ChipWait | null = null;
  constructor(private readonly of: (chip: Chip) => Promise<ChipWait | null> = (chip) => ChipWait.of(chip)) {}

  /** After the model started. Never fails: without this it still runs. */
  async runsIn(ort: HasChip, backend: string): Promise<Wait | null> {
    this.close();
    try {
      const device = backend === "webgpu" && ((await ort.env.webgpu?.device) as Chip | undefined);
      this.chip = device ? await this.of(device) : null;
    } catch {
      // Then it's as it was before this.
    }
    return this.chip?.wait ?? null;
  }
  /** Undefined on the processor, and when it couldn't be measured. */
  get is(): Wait["is"] | undefined {
    return this.chip?.wait.is;
  }
  during<T>(work: () => Promise<T>): Promise<T> {
    return this.chip ? this.chip.during(work) : work();
  }
  close(): void {
    this.chip?.close();
    this.chip = null;
  }
}

/** Not the first one: a timer in the browser can be almost due by then. */
async function fastest(chip: Chip, until: number): Promise<number> {
  const all: number[] = [];
  for (let i = 0; i < 3; i++) {
    const at = performance.now();
    chip.queue.submit([]);
    await answered(chip.queue.onSubmittedWorkDone(), until - at);
    all.push(performance.now() - at);
  }
  return Math.min(...all.slice(1));
}
async function answered(done: Promise<unknown>, atMost: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("no answer")), atMost)));
  try {
    await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

const ms = (n: number) => `${Math.max(1, Math.round(n))} ms`;
export const waitInWords = (wait: Wait): string =>
  wait.is === "ok"
    ? `The browser there hears at once that the graphics chip is done (${ms(wait.ms)}).`
    : wait.is === "helped"
      ? `The browser there hears late that the graphics chip is done: after ${ms(wait.ms)}. This page gets round that: ${ms(wait.then)}.`
      : `The browser there hears late that the graphics chip is done: after ${ms(wait.ms)}. This page can't get round that.`;
/** For the copied numbers. */
export const waitInShort = (wait: Wait): string =>
  wait.is === "helped"
    ? `${ms(wait.ms)}, with the way around it ${ms(wait.then)}: used`
    : `${ms(wait.ms)}, the way around it: ${wait.is === "ok" ? "not needed" : "doesn't help, not used"}`;
