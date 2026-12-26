import type { CameraGives, PictureSize } from "../cameraSize";

/**
 * What the video costs the camera model: how often it looks without video, with it, and without it again. And at the end
 * what a larger picture of the camera costs.
 */

const MINUTE = 60_000;
export const PLAN = [
  { video: false, ms: 5 * MINUTE },
  { video: true, ms: 10 * MINUTE },
  { video: false, ms: 5 * MINUTE },
  { video: false, ms: 2 * MINUTE, large: true },
] as const;
/** The lowest speed is over so long: that is what decides whether a dart is missed. */
const SPAN_MS = 5000;
const TICK_MS = 250;
/** A camera that says nothing for so long doesn't change any more. */
const NO_ANSWER_MS = 15_000;
/** Muted for so long in a row, the camera has stopped. A browser can mute it for a moment while its settings change. */
const MUTED_MS = 5000;

interface PlannedPart {
  video: boolean;
  ms: number;
  /** With a larger picture of the camera. The last part: whatever goes wrong there, the others are done. */
  large?: boolean;
}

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
  /** How long each look took, in ms. */
  took: number[];
  /** Only with a larger picture: what came of it. `trouble`: why it stopped early, or never began. */
  large?: { got: PictureSize | null; trouble: string | null };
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

const middle = (numbers: readonly number[]) => [...numbers].sort((a, b) => a - b)[numbers.length >> 1];
const said = (size: PictureSize | null) =>
  size
    ? `${size.width} x ${size.height}${size.fps === undefined ? "" : `, ${size.fps} a second`}`
    : "the browser doesn't say";

/** More than this only says that it went wrong all the time. */
const MAX_NOTES = 60;

/** As text to copy. Nothing in it says where someone is: no address and no room. */
export function measured(
  parts: readonly Part[],
  about: {
    battery: string;
    browser: string;
    model: string | null;
    notes: readonly { at: number; what: string }[];
    /** The camera's picture during the first parts, and the largest that it says it can give. */
    picture: PictureSize | null;
    most: PictureSize | null;
    /** After the part with a larger picture. */
    afterwards?: string;
  },
): string {
  const { battery, browser, model, notes, picture, most, afterwards } = about;
  const one = (n: number) => n.toFixed(1);
  const lines = parts.flatMap((part) => {
    const { large } = part;
    const asked = large ? [`  asked for 3840 x 2160${large.got ? `, got ${said(large.got)}` : ""}`] : [];
    const trouble = large?.trouble ? [`  ${large.trouble}`] : [];
    if (large && part.looks.length === 0) return ["With a larger picture: not measured", ...asked, ...trouble];
    const minutes = Array.from({ length: Math.max(1, Math.ceil((part.ms - SPAN_MS) / MINUTE)) }, (_, i) => {
      const n = part.looks.filter((t) => t >= i * MINUTE && t < (i + 1) * MINUTE).length;
      return one(perSecond(n, Math.min(MINUTE, part.ms - i * MINUTE)));
    });
    return [
      `${large ? "With a larger picture" : part.video ? "With video" : "Without video"}, ${clock(part.ms)}: ${one(perSecond(part.looks.length, part.ms))} looks a second, lowest ${one(lowest(part))}`,
      `  each minute: ${minutes.join(" ")}`,
      ...(part.took.length > 0 ? [`  one look: ${Math.round(middle(part.took)!)} ms, the middle one`] : []),
      ...asked,
      ...trouble,
      `  pictures sent: ${part.sentMs > 0 ? `${one(perSecond(part.sent, part.sentMs))} a second` : part.shownMs > 0 ? "the browser doesn't say" : "none"}`,
      ...(part.video ? [`  on the TV for ${clock(part.shownMs)}, times stopped by itself: ${part.stops}`] : []),
      ...(part.hiddenMs >= 1000 ? [`  the page was out of view for ${clock(part.hiddenMs)}`] : []),
    ];
  });
  return [
    "Knurl: the camera with and without video",
    ...lines,
    ...(notes.length > 0 ? ["The picture:", ...notes.map(({ at, what }) => `  ${clock(at)} ${what}`)] : []),
    `The camera's picture: ${said(picture)}`,
    `The largest that the camera says it can give: ${said(most)}`,
    ...(afterwards === undefined ? [] : [`Its picture afterwards: ${afterwards}`]),
    `Model: ${model === null ? "it didn't look" : model === "webgpu" ? "WebGPU" : model.toUpperCase()}`,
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
  /** The camera's picture now, the largest it says it can give, and whether it gives one now. */
  camera(): { now: PictureSize | null; most: PictureSize | null; gives: CameraGives };
  /** Asks the camera for a larger picture, or for the usual one again. Rejects when it refuses. */
  ask(large: boolean): Promise<void>;
  /** Keeps this result when the page is loaded again, until `null`. */
  keep(result: string | null): void;
  /** What was kept before the page was loaded again. */
  kept(): string | null;
  browser: string;
}

export interface Measurement {
  /** Null when nothing is being measured. */
  now: { part: number; of: number; video: boolean; large?: boolean; leftMs: number } | null;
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
  /** The camera's picture before it was asked for a larger one. */
  private picture: PictureSize | null = null;
  /** The camera was asked for a larger picture, and that hasn't come yet. */
  private asking = false;
  private mutedSince: number | null = null;

  constructor(
    private readonly page: Measurable,
    private readonly plan: readonly PlannedPart[] = PLAN,
  ) {
    this.state = { now: null, result: page.kept() };
  }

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
    this.asking = false;
    this.page.keep(null);
    this.startedAt = performance.now();
    this.battery = this.page.battery().catch(() => null);
    this.next();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** The model looked at a picture. */
  readonly looked = (at: number, tookMs: number): void => {
    if (!this.state.now || this.asking) return;
    const part = this.parts.at(-1)!;
    part.looks.push(at - this.began);
    part.took.push(tookMs);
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
    const { parts } = this;
    const wasLarge = parts.at(-1)!.large !== undefined;
    const about = this.about();
    this.set({ now: null, result: measured(parts, { ...about, battery: "one moment" }) });
    // Going back can also go wrong.
    if (wasLarge) this.page.keep(measured(parts, { ...about, battery: "not known" }));
    const back = wasLarge ? this.answer(false).then((trouble) => this.afterwards(trouble)) : undefined;
    void Promise.all([this.battery, this.page.battery().catch(() => null), back]).then(([before, after, then]) => {
      const text =
        before && after ? `${say(before)} at the start, ${say(after)} at the end` : "the browser doesn't say";
      const all = { ...about, battery: text, ...(then && { afterwards: then.is }) };
      if (this.state.now || this.parts !== parts) return;
      const result = measured(parts, all);
      this.set({ now: null, result });
      // Without a camera the page has to be loaded again, and then the result is still there.
      if (then) this.page.keep(then.stopped ? result : null);
    });
  };

  private about() {
    const [{ most, now }, { browser, notes }] = [this.page.camera(), { browser: this.page.browser, notes: this.notes }];
    return { browser, notes, model: this.page.model(), picture: this.picture ?? now, most };
  }

  private async afterwards(trouble: string | null): Promise<{ is: string; stopped: boolean }> {
    if (await this.waitsInVain())
      return { is: "none, the camera stopped. Load the page again to go on", stopped: true };
    return { is: `${said(this.page.camera().now)}${trouble ? ` (${trouble})` : ""}`, stopped: false };
  }

  private hasStopped(): boolean {
    const { gives } = this.page.camera();
    const now = performance.now();
    this.mutedSince = gives === "muted" ? (this.mutedSince ?? now) : null;
    return gives === "ended" || (this.mutedSince !== null && now - this.mutedSince >= MUTED_MS);
  }

  /** Waits until the camera gives a picture. Returns true when it has stopped. */
  private async waitsInVain(): Promise<boolean> {
    this.mutedSince = null;
    while (!this.hasStopped()) {
      if (this.mutedSince === null) return false;
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
    }
    return true;
  }

  /** What went wrong when it asked the camera for that, or null. */
  private answer(large: boolean): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("the camera didn't answer"), NO_ANSWER_MS);
    });
    // Only the kind of error: a browser can say more about the camera in its message.
    const asked = this.page.ask(large).then(
      () => null,
      (e: unknown) => `the camera refused (${e instanceof Error ? e.name : typeof e})`,
    );
    return Promise.race([asked, late]).finally(() => clearTimeout(timer));
  }

  /** The last part. A phone can load the page again when this takes too much memory, so what there is so far is kept. */
  private async larger(part: Part & { large: NonNullable<Part["large"]> }): Promise<void> {
    this.asking = true;
    this.picture = this.page.camera().now;
    part.large.trouble = "the page was loaded again while it tried this";
    this.page.keep(measured(this.parts, { ...this.about(), battery: "not known" }));
    part.large.trouble = "stopped before the camera answered";
    const trouble = (await this.answer(true)) ?? ((await this.waitsInVain()) ? "the camera stopped" : null);
    // Someone stopped it meanwhile, and measures again.
    if (this.parts.at(-1) !== part) return;
    const { now } = this.page.camera();
    const area = (size: PictureSize | null) => (size ? size.width * size.height : 0);
    part.large.got = now;
    part.large.trouble = trouble ?? (area(now) > area(this.picture) ? null : "the picture didn't get larger");
    if (part.large.trouble) return this.stop();
    this.asking = false;
    this.began = this.tickedAt = performance.now();
  }

  private tick(): void {
    if (this.asking) return;
    const { large } = this.parts.at(-1)!;
    if (large && this.hasStopped()) {
      large.trouble = "the camera stopped during this";
      return this.stop();
    }
    this.count();
    void this.countSent(this.parts.at(-1)!);
    const part = this.plan[this.parts.length - 1]!;
    if (this.parts.at(-1)!.ms >= part.ms) return this.parts.length < this.plan.length ? this.next() : this.stop();
    this.tell();
  }

  private next(): void {
    const { video, large } = this.plan[this.parts.length]!;
    const part = { ...{ video, ms: 0, looks: [], took: [], shownMs: 0, stops: 0, hiddenMs: 0, sent: 0, sentMs: 0 } };
    const tries = { got: null, trouble: null };
    this.parts.push(large ? { ...part, large: tries } : part);
    this.sent = null;
    this.began = this.tickedAt = performance.now();
    this.was = "other";
    this.page.turn(video);
    this.tell();
    const now = this.parts.at(-1)!;
    if (now.large) void this.larger(now as Part & { large: NonNullable<Part["large"]> });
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
    const { video, large, ms } = this.plan[this.parts.length - 1]!;
    const leftMs = Math.ceil((ms - this.parts.at(-1)!.ms) / 1000) * 1000;
    if (this.state.now?.part === this.parts.length && this.state.now.leftMs === leftMs) return;
    const now = { part: this.parts.length, of: this.plan.length, video, ...(large && { large }), leftMs };
    this.set({ now, result: null });
  }

  private set(state: Measurement): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
