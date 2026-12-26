import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lowest, measured, Measuring, type Measurable, type Part } from "./measure";

/** Looks this often from one moment to another, in seconds. */
const looks = (perSecond: number, from: number, to: number) =>
  Array.from({ length: Math.round((to - from) * perSecond) }, (_, i) => from * 1000 + (i * 1000) / perSecond);
const part = (o: Partial<Part>): Part => ({
  ...{ video: false, ms: 0, looks: [], took: [], shownMs: 0, stops: 0, hiddenMs: 0, sent: 0, sentMs: 0 },
  ...o,
});
const FULL_HD = { width: 1920, height: 1080, fps: 30 };
const LARGE = { width: 3840, height: 2160, fps: 30 };
const ABOUT = {
  ...{ battery: "80%, charging", browser: "Test 1.0", model: "wasm", notes: [] },
  ...{ picture: FULL_HD, most: { width: 4032, height: 3024, fps: 60 } },
};

it("says how often the camera looked, minute by minute, and the lowest five seconds", () => {
  const parts = [
    // A part ends just after its time, and those last looks aren't a minute.
    part({ ms: 120_040, looks: looks(8, 0, 120.04), took: [90, 2000, 101.6, 80, 110] }),
    part({
      ...{ video: true, ms: 90_000, shownMs: 81_000, stops: 1, hiddenMs: 3000, sent: 440, sentMs: 80_000 },
      looks: [...looks(6, 0, 60), ...looks(2, 60, 70), ...looks(4, 70, 90)],
    }),
  ];
  expect(measured(parts, ABOUT).split("\n")).toEqual([
    "Knurl: the camera with and without video",
    "Without video, 2:00: 8.0 looks a second, lowest 8.0",
    "  each minute: 8.0 8.0",
    "  one look: 102 ms, the middle one",
    "  pictures sent: none",
    "With video, 1:30: 5.1 looks a second, lowest 2.0",
    "  each minute: 6.0 3.3",
    "  pictures sent: 5.5 a second",
    "  on the TV for 1:21, times stopped by itself: 1",
    "  the page was out of view for 0:03",
    "The camera's picture: 1920 x 1080, 30 a second",
    "The largest that the camera says it can give: 4032 x 3024, 60 a second",
    "Model: WASM",
    "Battery: 80%, charging",
    "Browser: Test 1.0",
  ]);
  expect(measured(parts, { ...ABOUT, model: "webgpu" })).toContain("\nModel: WebGPU\n");
  expect(measured(parts, { ...ABOUT, model: null })).toContain("\nModel: it didn't look\n");
  // Not every browser says all of it.
  const unsaid = measured(parts, { ...ABOUT, picture: { width: 1280, height: 720 }, most: null });
  expect(unsaid).toContain(
    "\nThe camera's picture: 1280 x 720\nThe largest that the camera says it can give: the browser doesn't say\n",
  );
  // It was on the TV, so pictures were sent.
  expect(measured([part({ video: true, ms: 9000, shownMs: 8000 })], ABOUT)).toContain(
    "  pictures sent: the browser doesn't say",
  );
});

it("also counts a camera that stands still, and a part that was cut short", () => {
  expect(lowest({ ms: 20_000, looks: [...looks(5, 0, 8), ...looks(5, 14, 20)] })).toBe(0);
  expect(lowest({ ms: 2000, looks: looks(5, 0, 2) })).toBe(5);
  expect(lowest({ ms: 0, looks: [] })).toBe(0);
  expect(measured([part({ video: true })], ABOUT)).toContain("0.0 looks a second");
});

beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] }));
afterEach(() => void vi.useRealTimers());

const PARTS = [
  { video: false, ms: 10_000 },
  { video: true, ms: 20_000 },
  { video: false, ms: 10_000 },
];
const WITH_LARGE = [
  { video: false, ms: 5000 },
  { video: false, ms: 10_000, large: true },
];

function setup(
  battery: Measurable["battery"] = () => Promise.resolve({ charging: true, level: 0.8 }),
  plan: ConstructorParameters<typeof Measuring>[1] = PARTS,
) {
  const turned: boolean[] = [];
  const page = {
    ...{ video: "other" as ReturnType<Measurable["video"]>, hidden: false },
    /** Pictures over this connection so far. */
    sent: null as Awaited<ReturnType<Measurable["sent"]>>,
    camera: { now: FULL_HD, most: LARGE, gives: "picture" } as ReturnType<Measurable["camera"]>,
    /** What the camera does when it is asked. By itself it gives what it was asked for. */
    ask: (large: boolean) => {
      page.camera = { ...page.camera, now: large ? LARGE : FULL_HD };
      return Promise.resolve();
    },
    asked: [] as boolean[],
    /** What the tab has at this moment. */
    kept: null as string | null,
  };
  const m = new Measuring(
    {
      ...{ turn: (on) => turned.push(on), video: () => page.video, isHidden: () => page.hidden, battery },
      ...{ browser: "Test", model: () => "webgpu", sent: () => Promise.resolve(page.sent) },
      ...{ camera: () => page.camera, keep: (result) => (page.kept = result), kept: () => page.kept },
      ask: (large) => {
        page.asked.push(large);
        return page.ask(large);
      },
    },
    plan,
  );
  const look = async (perSecond: number, ms: number, tookMs = 100) => {
    for (let t = 0; t < ms; t += 1000 / perSecond) {
      await vi.advanceTimersByTimeAsync(1000 / perSecond);
      m.looked(performance.now(), tookMs);
    }
  };
  return { m, page, turned, look, lines: () => m.current().result!.split("\n") };
}

it("goes through the parts by itself, says where it is, and leaves the switch as it was", async () => {
  const { m, page, turned, look, lines } = setup();
  m.note("before it began");
  m.start(true);
  expect(m.current().now).toEqual({ part: 1, of: 3, video: false, leftMs: 10_000 });
  await look(8, 5000);
  expect(m.current().now).toMatchObject({ part: 1, leftMs: 5000 });
  await look(8, 5000);
  expect(m.current().now).toMatchObject({ part: 2, video: true });
  page.video = "shown";
  await look(8, 10_000);
  m.note("gone: the connection was lost");
  page.video = "slow";
  await look(8, 10_000);
  page.video = "other";
  expect(m.current().now).toMatchObject({ part: 3, video: false });
  page.hidden = true;
  await look(8, 2000);
  page.hidden = false;
  await look(8, 8500);
  expect(m.current().now).toBeNull();
  expect(turned).toEqual([false, true, false, true]);
  expect(page.asked).toEqual([]);
  expect(lines()).toEqual([
    "Knurl: the camera with and without video",
    expect.stringMatching(/^Without video, 0:10: [78]\.\d looks a second, lowest [78]\.\d$/),
    expect.stringMatching(/^ {2}each minute: [78]\.\d$/),
    "  one look: 100 ms, the middle one",
    "  pictures sent: none",
    expect.stringMatching(/^With video, 0:20: 8\.\d looks/),
    expect.stringMatching(/^ {2}each/),
    "  one look: 100 ms, the middle one",
    "  pictures sent: the browser doesn't say",
    "  on the TV for 0:10, times stopped by itself: 1",
    expect.stringMatching(/^Without video, 0:10/),
    expect.stringMatching(/^ {2}each/),
    "  one look: 100 ms, the middle one",
    "  pictures sent: none",
    "  the page was out of view for 0:02",
    "The picture:",
    "  0:20 gone: the connection was lost",
    "The camera's picture: 1920 x 1080, 30 a second",
    "The largest that the camera says it can give: 3840 x 2160, 30 a second",
    "Model: WebGPU",
    "Battery: 80%, charging at the start, 80%, charging at the end",
    "Browser: Test",
  ]);
});

it("counts the pictures that were sent, only while they were, and over every connection", async () => {
  const { m, page, look, lines } = setup();
  m.start(false);
  await look(5, 10_000);
  const send = async (of: string, perSecond: number, from: number, seconds: number) => {
    for (let i = 0; i <= seconds * 4; i++) {
      page.sent = { of, pictures: from + (i * perSecond) / 4 };
      await look(4, 250);
    }
  };
  await send("one", 4, 100, 5);
  // The board was out of view for a while.
  page.sent = null;
  await look(5, 3000);
  await send("one", 4, 120, 5);
  // It dropped out, and another connection starts at nothing.
  await send("two", 12, 0, 5);
  page.sent = null;
  await look(5, 1000);
  m.stop();
  const line = lines().find((l) => /sent: \d/.test(l))!;
  // 100 pictures in 15 seconds.
  expect(Number(/[\d.]+/.exec(line)![0])).toBeCloseTo(6.7, 0);
  expect(lines().filter((l) => l.includes("sent: none"))).toHaveLength(1);
});

it("can be stopped, and gives what there is so far", async () => {
  const { m, turned, look, lines } = setup(() => Promise.reject(new Error("no")));
  m.start(false);
  await look(5, 13_000);
  m.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(m.current().now).toBeNull();
  expect(turned.at(-1)).toBe(false);
  expect(lines()).toHaveLength(15);
  expect(lines()).toContain("Battery: the browser doesn't say");
  const before = m.current().result;
  await look(5, 60_000);
  expect(m.current()).toEqual({ now: null, result: before });
  // Once more, from the start.
  m.start(false);
  expect(m.current()).toMatchObject({ now: { part: 1 }, result: null });
});

/** The part before the larger picture, which is done whatever happens next. */
const FIRST = expect.stringMatching(/^Without video, 0:05: [45]\.\d looks a second/) as string;
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(
  () =>
    void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] }),
);

it("ends with a larger picture of the camera, says what came of it, and goes back", async () => {
  const { m, page, turned, look, lines } = setup(undefined, WITH_LARGE);
  let give = () => undefined as void;
  page.ask = (large) =>
    new Promise<void>((resolve) => {
      give = () => {
        page.camera = { ...page.camera, now: large ? { ...LARGE, fps: 24 } : FULL_HD };
        resolve();
      };
    });
  m.start(false);
  await look(5, 5000);
  expect(m.current().now).toMatchObject({ part: 2, of: 2, video: false, large: true, leftMs: 10_000 });
  expect(page.asked).toEqual([true]);
  // Until it comes the picture is the usual one, or stands still: that says nothing about the larger one.
  await look(5, 3000, 7);
  expect(m.current().now).toMatchObject({ leftMs: 10_000 });
  give();
  await look(2, 10_500, 300);
  expect(m.current().now).toBeNull();
  expect(page.asked).toEqual([true, false]);
  give();
  await settle();
  expect(turned).toEqual([false, false, false]);
  const from = lines().findIndex((l) => l.startsWith("With a larger"));
  expect(lines()[1]).toEqual(FIRST);
  expect(lines().slice(from)).toEqual([
    expect.stringMatching(/^With a larger picture, 0:10: [12]\.\d looks a second, lowest [12]\.\d$/),
    expect.stringMatching(/^ {2}each minute: [12]\.\d$/),
    "  one look: 300 ms, the middle one",
    "  asked for 3840 x 2160, got 3840 x 2160, 24 a second",
    "  pictures sent: none",
    // During the other parts.
    "The camera's picture: 1920 x 1080, 30 a second",
    "The largest that the camera says it can give: 3840 x 2160, 30 a second",
    "Its picture afterwards: 1920 x 1080, 30 a second",
    ...["Model: WebGPU", "Battery: 80%, charging at the start, 80%, charging at the end", "Browser: Test"],
  ]);
  expect(page.kept).toBeNull();
});

const failures: Record<
  string,
  [ask: (page: ReturnType<typeof setup>["page"]) => Promise<void>, got: string, why: string]
> = {
  refuses: [
    () => Promise.reject(new DOMException("camera 1 of Gerrit can't", "OverconstrainedError")),
    ...([", got 1920 x 1080, 30 a second", "the camera refused (OverconstrainedError)"] as const),
  ],
  "never answers": [
    () => new Promise(() => undefined),
    ...([", got 1920 x 1080, 30 a second", "the camera didn't answer"] as const),
  ],
  "gives the usual picture": [
    () => Promise.resolve(),
    ...([", got 1920 x 1080, 30 a second", "the picture didn't get larger"] as const),
  ],
  stops: [
    (page) => {
      page.camera = { ...page.camera, now: null, gives: "ended" };
      return Promise.resolve();
    },
    ...(["", "the camera stopped"] as const),
  ],
};
for (const [what, [ask, got, why]] of Object.entries(failures))
  it(`keeps the other parts when the camera ${what} at a larger picture`, async () => {
    const { m, page, look, lines } = setup(undefined, WITH_LARGE);
    page.ask = (large) => (large ? ask(page) : Promise.resolve());
    m.start(true);
    await look(5, 5000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(m.current().now).toBeNull();
    expect(page.asked).toEqual([true, false]);
    expect(lines()[1]).toEqual(FIRST);
    const from = lines().findIndex((l) => l.startsWith("With a larger"));
    expect(lines().slice(from, from + 4)).toEqual([
      ...["With a larger picture: not measured", `  asked for 3840 x 2160${got}`, `  ${why}`],
      "The camera's picture: 1920 x 1080, 30 a second",
    ]);
    expect(lines().join()).not.toContain("Gerrit");
  });

it("keeps the result over a reload when the camera stops during the larger picture", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  m.start(false);
  await look(5, 5000);
  await look(2, 4000);
  page.ask = () => Promise.reject(new DOMException("", "InvalidStateError"));
  page.camera = { ...page.camera, now: null, gives: "ended" };
  await look(2, 500);
  expect(m.current().now).toBeNull();
  await settle();
  expect(lines()[1]).toEqual(FIRST);
  expect(lines().find((l) => l.startsWith("With a larger"))).toMatch(/^With a larger picture, 0:0[45]: [12]\.\d looks/);
  expect(lines()).toContain("  the camera stopped during this");
  expect(lines()).toContain("Its picture afterwards: none, the camera stopped. Load the page again to go on");
  expect(page.kept).toBe(m.current().result);
});

it("says so when the usual picture doesn't come back", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  m.start(false);
  await look(5, 5000);
  await look(5, 2000);
  page.ask = () => Promise.reject(new DOMException("", "OverconstrainedError"));
  m.stop();
  // Going back can also make a phone load the page again.
  expect(page.kept).toMatch(/\nWithout video, 0:05[^]*\nWith a larger picture, 0:0\d/);
  await settle();
  expect(lines()).toContain(
    "Its picture afterwards: 3840 x 2160, 30 a second (the camera refused (OverconstrainedError))",
  );
  expect(page.kept).toBeNull();
});

it("has the other parts after the phone loaded the page again, until it measures again", async () => {
  const before = setup(undefined, WITH_LARGE);
  before.page.ask = () => new Promise(() => undefined);
  before.m.start(false);
  await before.look(5, 4600);
  expect(before.page.kept).toBeNull();
  await before.look(5, 600);
  const { kept } = before.page;
  const lines = kept!.split("\n");
  expect(lines[1]).toEqual(FIRST);
  expect(lines).toContain("  the page was loaded again while it tried this");
  expect(lines).toContain("Battery: not known");

  const { page } = before;
  const m = new Measuring({
    ...{ turn: () => undefined, video: () => "other", isHidden: () => false, battery: () => Promise.resolve(null) },
    ...{ browser: "Test", model: () => null, sent: () => Promise.resolve(null), camera: () => page.camera },
    ...{ ask: page.ask, keep: (result) => (page.kept = result), kept: () => kept },
  });
  expect(m.current()).toEqual({ now: null, result: kept });
  m.start(false);
  expect(m.current()).toMatchObject({ now: { part: 1, of: 4 }, result: null });
  expect(page.kept).toBeNull();
  m.stop();
});

it("can be stopped while it waits for the larger picture, and then a late answer changes nothing", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  let give = () => undefined as void;
  page.ask = (large) => (large ? new Promise<void>((resolve) => (give = resolve)) : Promise.resolve());
  m.start(false);
  await look(5, 6000);
  m.stop();
  await settle();
  const { result } = m.current();
  expect(lines()).toContain("With a larger picture: not measured");
  expect(lines()).toContain("  stopped before the camera answered");
  give();
  await look(5, 20_000);
  expect(m.current()).toEqual({ now: null, result });
  expect(page.asked).toEqual([true, false]);
});

it("measures again from the start, whatever the camera still answers to the last time", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  let refuse = () => undefined as void;
  page.ask = (large) =>
    large
      ? new Promise<void>((_, reject) => (refuse = () => reject(new DOMException("", "AbortError"))))
      : Promise.resolve();
  m.start(false);
  await look(5, 6000);
  m.stop();
  await settle();
  m.start(false);
  await look(5, 2000);
  refuse();
  await look(5, 1000);
  expect(m.current().now).toMatchObject({ part: 1, leftMs: 2000 });
  m.stop();
  await settle();
  expect(lines()[1]).toMatch(/^Without video, 0:03: [45]\.\d looks a second/);
});

/** The camera gives no picture for so long, and then goes on. */
async function mute(page: ReturnType<typeof setup>["page"], ms: number) {
  page.camera = { ...page.camera, gives: "muted" };
  await vi.advanceTimersByTimeAsync(ms);
  page.camera = { ...page.camera, gives: "picture" };
}

it("goes on when the browser holds the camera back for a moment: at the answer, halfway, and after going back", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  page.ask = (large) => {
    // While its settings change.
    page.camera = { ...page.camera, gives: "muted", now: large ? LARGE : FULL_HD };
    return Promise.resolve();
  };
  m.start(false);
  await look(5, 5000);
  await mute(page, 4500);
  await vi.advanceTimersByTimeAsync(250);
  // The time without a picture isn't time with a larger one.
  expect(m.current().now).toMatchObject({ part: 2, leftMs: 10_000 });
  // Twice, together longer than what is too long in a row.
  for (let i = 0; i < 2; i++) {
    await mute(page, 3000);
    await look(2, 1000);
  }
  await look(2, 2500);
  expect(m.current().now).toBeNull();
  await mute(page, 400);
  await vi.advanceTimersByTimeAsync(250);
  expect(lines().join("\n")).not.toContain("stopped");
  expect(lines()).toContainEqual(expect.stringMatching(/^With a larger picture, 0:10: /));
  expect(lines()).toContain("  asked for 3840 x 2160, got 3840 x 2160, 30 a second");
  expect(lines()).toContain("Its picture afterwards: 1920 x 1080, 30 a second");
  expect(page.kept).toBeNull();
});

it("says that the camera stopped when it gives no picture for five seconds in a row", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  m.start(false);
  await look(5, 5000);
  await look(2, 2000);
  page.camera = { ...page.camera, gives: "muted" };
  await vi.advanceTimersByTimeAsync(4500);
  expect(m.current().now).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1000);
  expect(m.current().now).toBeNull();
  expect(lines()).toContain("  the camera stopped during this");
  // It can still come back, and until that is known the result is kept.
  expect(page.kept).toContain("the camera stopped during this");
  await vi.advanceTimersByTimeAsync(5500);
  expect(lines()).toContain("Its picture afterwards: none, the camera stopped. Load the page again to go on");
  expect(page.kept).toBe(m.current().result);
});

it("doesn't wait for ever for a camera that gives no picture at the larger size", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  page.ask = () => Promise.resolve(void (page.camera = { ...page.camera, gives: "muted" }));
  m.start(false);
  await look(5, 5000);
  await vi.advanceTimersByTimeAsync(5500);
  expect(m.current().now).toBeNull();
  expect(lines()).toContain("With a larger picture: not measured");
  expect(lines()).toContain("  the camera stopped");
});

it("keeps the result when the camera gives no picture any more after going back", async () => {
  const { m, page, look, lines } = setup(undefined, WITH_LARGE);
  m.start(false);
  await look(5, 5000);
  await look(2, 3000);
  page.ask = () => Promise.resolve(void (page.camera = { ...page.camera, now: FULL_HD, gives: "muted" }));
  m.stop();
  await vi.advanceTimersByTimeAsync(4500);
  expect(lines().join()).not.toContain("afterwards");
  expect(page.kept).toContain("With a larger picture, 0:0");
  await vi.advanceTimersByTimeAsync(1000);
  expect(lines()).toContain("Its picture afterwards: none, the camera stopped. Load the page again to go on");
  expect(page.kept).toBe(m.current().result);
});
