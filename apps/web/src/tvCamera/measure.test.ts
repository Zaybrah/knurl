import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lowest, measured, Measuring, type Measurable, type Part } from "./measure";

/** Looks this often from one moment to another, in seconds. */
const looks = (perSecond: number, from: number, to: number) =>
  Array.from({ length: Math.round((to - from) * perSecond) }, (_, i) => from * 1000 + (i * 1000) / perSecond);
const part = (o: Partial<Part>): Part => ({ video: false, ms: 0, looks: [], shownMs: 0, stops: 0, hiddenMs: 0, ...o });

it("says how often the camera looked, minute by minute, and the lowest five seconds", () => {
  const parts = [
    // A part ends just after its time, and those last looks aren't a minute.
    part({ ms: 120_040, looks: looks(8, 0, 120.04) }),
    part({
      ...{ video: true, ms: 90_000, shownMs: 81_000, stops: 1, hiddenMs: 3000 },
      looks: [...looks(6, 0, 60), ...looks(2, 60, 70), ...looks(4, 70, 90)],
    }),
  ];
  expect(measured(parts, "80%, charging", "Test 1.0").split("\n")).toEqual([
    "Knurl: the camera with and without video",
    "Without video, 2:00: 8.0 looks a second, lowest 8.0",
    "  each minute: 8.0 8.0",
    "With video, 1:30: 5.1 looks a second, lowest 2.0",
    "  each minute: 6.0 3.3",
    "  on the TV for 1:21, times stopped by itself: 1",
    "  the page was out of view for 0:03",
    "Battery: 80%, charging",
    "Browser: Test 1.0",
  ]);
});

it("also counts a camera that stands still, and a part that was cut short", () => {
  expect(lowest({ ms: 20_000, looks: [...looks(5, 0, 8), ...looks(5, 14, 20)] })).toBe(0);
  expect(lowest({ ms: 2000, looks: looks(5, 0, 2) })).toBe(5);
  expect(lowest({ ms: 0, looks: [] })).toBe(0);
  expect(measured([part({ video: true })], "", "x")).toContain("0.0 looks a second");
});

beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] }));
afterEach(() => void vi.useRealTimers());

function setup(battery: Measurable["battery"] = () => Promise.resolve({ charging: true, level: 0.8 })) {
  const turned: boolean[] = [];
  const page = { video: "other" as ReturnType<Measurable["video"]>, hidden: false };
  const plan = [
    { video: false, ms: 10_000 },
    { video: true, ms: 20_000 },
    { video: false, ms: 10_000 },
  ];
  const m = new Measuring(
    { turn: (on) => turned.push(on), video: () => page.video, isHidden: () => page.hidden, battery, browser: "Test" },
    plan,
  );
  const look = async (perSecond: number, ms: number) => {
    for (let t = 0; t < ms; t += 1000 / perSecond) {
      await vi.advanceTimersByTimeAsync(1000 / perSecond);
      m.looked(performance.now());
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
  expect(lines()).toEqual([
    "Knurl: the camera with and without video",
    expect.stringMatching(/^Without video, 0:10: [78]\.\d looks a second, lowest [78]\.\d$/),
    expect.stringMatching(/^ {2}each minute: [78]\.\d$/),
    expect.stringMatching(/^With video, 0:20: 8\.\d looks/),
    expect.stringMatching(/^ {2}each/),
    "  on the TV for 0:10, times stopped by itself: 1",
    expect.stringMatching(/^Without video, 0:10/),
    expect.stringMatching(/^ {2}each/),
    "  the page was out of view for 0:02",
    "The picture:",
    "  0:20 gone: the connection was lost",
    "Battery: 80%, charging at the start, 80%, charging at the end",
    "Browser: Test",
  ]);
});

it("can be stopped, and gives what there is so far", async () => {
  const { m, turned, look, lines } = setup(() => Promise.reject(new Error("no")));
  m.start(false);
  await look(5, 13_000);
  m.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(m.current().now).toBeNull();
  expect(turned.at(-1)).toBe(false);
  expect(lines()).toHaveLength(8);
  expect(lines()).toContain("Battery: the browser doesn't say");
  const before = m.current().result;
  await look(5, 60_000);
  expect(m.current()).toEqual({ now: null, result: before });
  // Once more, from the start.
  m.start(false);
  expect(m.current()).toMatchObject({ now: { part: 1 }, result: null });
});
