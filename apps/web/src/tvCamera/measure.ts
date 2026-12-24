/** What the video costs the camera model: how often it looks without video, with it, and without it again. */

const MINUTE = 60_000;
export const PLAN = [
  { video: false, ms: 5 * MINUTE },
  { video: true, ms: 10 * MINUTE },
  { video: false, ms: 5 * MINUTE },
] as const;
/** The lowest speed is over so long: that is what decides whether a dart is missed. */
const SPAN_MS = 5000;
const TICK_MS = 250;

export interface Part {
  video: boolean;
  ms: number;
  /** When the model looked, in ms since this part began. */
  looks: number[];
  /** How much of this part the picture was on the TV. */
  shownMs: number;
  /** How often the video stopped because the camera looked too little. */
  stops: number;
  /** How much of this part the page was out of view, for example behind the lock screen. */
  hiddenMs: number;
  /** Pictures that left the phone, and in how much time. */
  sent: number;
  sentMs: number;
}

const perSecond = (looks: number, ms: number) => (ms > 0 ? (looks * 1000) / ms : 0);
export const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The fewest looks a second over any five seconds, second by second. */
export function lowest({ looks, ms }: Pick<Part, "looks" | "ms">): number {
  let least = Infinity;
  for (let from = 0; from + SPAN_MS <= ms; from += 1000) {
    const n = looks.filter((t) => t >= from && t < from + SPAN_MS).length;
    least = Math.min(least, perSecond(n, SPAN_MS));
  }
  return least === Infinity ? perSecond(looks.length, ms) : least;
}

/** More than this only says that it went wrong all the time. */
const MAX_NOTES = 60;

const MODELS: Record<string, string> = { webgpu: "WebGPU", wasm: "WASM", "wasm-worker": "WASM, in a worker" };

/** As text to copy. Nothing in it says where someone is: no address and no room. */
export function measured(
  parts: readonly Part[],
  about: { battery: string; browser: string; model: string | null; notes: readonly { at: number; what: string }[] },
): string {
  const { battery, browser, model, notes } = about;
  const one = (n: number) => n.toFixed(1);
  const lines = parts.flatMap((part) => {
    const minutes = Array.from({ length: Math.max(1, Math.ceil((part.ms - SPAN_MS) / MINUTE)) }, (_, i) => {
      const n = part.looks.filter((t) => t >= i * MINUTE && t < (i + 1) * MINUTE).length;
      return one(perSecond(n, Math.min(MINUTE, part.ms - i * MINUTE)));
    });
    return [
      `${part.video ? "With" : "Without"} video, ${clock(part.ms)}: ${one(perSecond(part.looks.length, part.ms))} looks a second, lowest ${one(lowest(part))}`,
      `  each minute: ${minutes.join(" ")}`,
      `  pictures sent: ${part.sentMs > 0 ? `${one(perSecond(part.sent, part.sentMs))} a second` : part.shownMs > 0 ? "the browser doesn't say" : "none"}`,
      ...(part.video ? [`  on the TV for ${clock(part.shownMs)}, times stopped by itself: ${part.stops}`] : []),
      ...(part.hiddenMs >= 1000 ? [`  the page was out of view for ${clock(part.hiddenMs)}`] : []),
    ];
  });
  return [
    "Knurl: the camera with and without video",
    ...lines,
    ...(notes.length > 0 ? ["The picture:", ...notes.map(({ at, what }) => `  ${clock(at)} ${what}`)] : []),
    `Model: ${model === null ? "it didn't look" : (MODELS[model] ?? model)}`,
    `Battery: ${battery}`,
    `Browser: ${browser}`,
  ].join("\n");
}

interface Battery {
  charging: boolean;
  level: number;
}

/** What it needs of the page. */
export interface Measurable {
  /** Turns the video on or off. */
  turn(on: boolean): void;
  video(): "shown" | "slow" | "other";
  /** Null when the browser doesn't say. */
  battery(): Promise<Battery | null>;
  isHidden(): boolean;
  /** So many pictures so far over this connection. Null while nothing is sent, or when the browser doesn't say. */
  sent(): Promise<{ of: unknown; pictures: number } | null>;
  /** What runs the camera model, null before it looked. */
  model(): string | null;
  browser: string;
}

export interface Measurement {
  /** Null when nothing is being measured. */
  now: { part: number; of: number; video: boolean; leftMs: number } | null;
  /** To copy, once it is done or stopped. */
  result: string | null;
}

const say = (b: Battery | null) =>
  b ? `${Math.round(b.level * 100)}%, ${b.charging ? "charging" : "not charging"}` : null;

/** Goes through the plan by itself, and leaves the switch as it was. */
export class Measuring {
  private state: Measurement = { now: null, result: null };
  private readonly listeners = new Set<() => void>();
  private parts: Part[] = [];
  /** What happened to the picture, and when since the start. */
  private notes: { at: number; what: string }[] = [];
  private startedAt = 0;
  private began = 0;
  private tickedAt = 0;
  private was: ReturnType<Measurable["video"]> = "other";
  private timer: ReturnType<typeof setInterval> | undefined;
  private battery: Promise<Battery | null> = Promise.resolve(null);
  private wasOn = false;
  private sent: { of: unknown; pictures: number; at: number } | null = null;

  constructor(
    private readonly page: Measurable,
    private readonly plan: readonly { video: boolean; ms: number }[] = PLAN,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): Measurement => this.state;

  start(wasOn: boolean): void {
    if (this.state.now) return;
    this.wasOn = wasOn;
    this.parts = [];
    this.notes = [];
    this.startedAt = performance.now();
    this.battery = this.page.battery().catch(() => null);
    this.next();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** The model looked at a picture. */
  readonly looked = (at: number): void => {
    if (this.state.now) this.parts.at(-1)!.looks.push(at - this.began);
  };

  note(what: string): void {
    if (this.state.now && this.notes.length < MAX_NOTES)
      this.notes.push({ at: performance.now() - this.startedAt, what });
  }

  /** Also when someone doesn't want to wait for the end: what there is so far can be copied. */
  readonly stop = (): void => {
    if (!this.state.now) return;
    this.count();
    clearInterval(this.timer);
    this.page.turn(this.wasOn);
    const { parts, notes } = this;
    const about = { browser: this.page.browser, model: this.page.model(), notes };
    this.set({ now: null, result: measured(parts, { ...about, battery: "one moment" }) });
    void Promise.all([this.battery, this.page.battery().catch(() => null)]).then(([before, after]) => {
      const text =
        before && after ? `${say(before)} at the start, ${say(after)} at the end` : "the browser doesn't say";
      if (!this.state.now && this.parts === parts)
        this.set({ now: null, result: measured(parts, { ...about, battery: text }) });
    });
  };

  private tick(): void {
    this.count();
    void this.countSent(this.parts.at(-1)!);
    const part = this.plan[this.parts.length - 1]!;
    if (this.parts.at(-1)!.ms >= part.ms) return this.parts.length < this.plan.length ? this.next() : this.stop();
    this.tell();
  }

  private next(): void {
    const { video } = this.plan[this.parts.length]!;
    this.parts.push({ video, ms: 0, looks: [], shownMs: 0, stops: 0, hiddenMs: 0, sent: 0, sentMs: 0 });
    this.sent = null;
    this.began = this.tickedAt = performance.now();
    this.was = "other";
    this.page.turn(video);
    this.tell();
  }

  private count(): void {
    const part = this.parts.at(-1)!;
    const now = performance.now();
    const passed = now - this.tickedAt;
    this.tickedAt = now;
    part.ms = now - this.began;
    const is = this.page.video();
    if (is === "shown") part.shownMs += passed;
    if (is === "slow" && this.was !== "slow") part.stops++;
    this.was = is;
    if (this.page.isHidden()) part.hiddenMs += passed;
  }

  private async countSent(part: Part): Promise<void> {
    const so = await this.page.sent().catch(() => null);
    const [before, at] = [this.sent, performance.now()];
    this.sent = so && { ...so, at };
    if (!so || before?.of !== so.of) return;
    part.sent += so.pictures - before!.pictures;
    part.sentMs += at - before!.at;
  }

  private tell(): void {
    const { video, ms } = this.plan[this.parts.length - 1]!;
    const leftMs = Math.ceil((ms - this.parts.at(-1)!.ms) / 1000) * 1000;
    if (this.state.now?.part === this.parts.length && this.state.now.leftMs === leftMs) return;
    this.set({ now: { part: this.parts.length, of: this.plan.length, video, leftMs }, result: null });
  }

  private set(state: Measurement): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
