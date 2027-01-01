import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const DAY = 24 * 3_600_000;
const S = "knurl-darts-0.0.70.onnx";
let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  phone({ link: true });
});
afterEach(() => void (vi.unstubAllGlobals(), vi.useRealTimers()));

const phone = (more: object | null) =>
  more ? kept.set("knurl.training", JSON.stringify({ id: 1, key: "k", saving: true, ...more })) : kept.clear();
/** A page that opens. */
async function open() {
  vi.resetModules();
  const model = await import("./whichModel");
  const { TrialLine } = await import("./components/TrialLine");
  const { logAbout } = await import("./logAbout");
  return {
    ...model,
    file: () => model.currentModel().file,
    log: () => logAbout().model,
    line: (playing = false) => renderToStaticMarkup(<TrialLine playing={playing} />),
  };
}

it("is only for a phone that the owner knows, and only after a yes", async () => {
  const usual = (await open()).USUAL.file;
  expect((await open()).file()).toBe(usual);
  (await open()).startTrial();
  expect((await open()).file()).toBe(S);
  // Turned on with the code.
  phone({});
  expect((await open()).file()).toBe(S);
  phone({ visitor: true });
  expect((await open()).file()).toBe(usual);
  const trial = kept.get("knurl.modelTrial")!;
  phone(null);
  kept.set("knurl.modelTrial", trial);
  expect((await open()).file()).toBe(usual);
});

it("goes on with the newest trial, for a week from then, on a phone that tried another one before", async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 20) });
  const until = Date.now() + 7 * DAY;
  // As the version with the trial before wrote it, also when that one didn't start.
  for (const failed of [{}, { failed: "start" }]) {
    vi.setSystemTime(until - 7 * DAY);
    kept.set("knurl.modelTrial", JSON.stringify({ until: until - DAY, ...failed }));
    const page = await open();
    expect([page.file(), page.currentTrial()]).toEqual([S, { until }]);
    // Only once.
    vi.setSystemTime(until - DAY);
    expect((await open()).currentTrial()).toEqual({ until });
    vi.setSystemTime(until + 1000);
    expect((await open()).currentTrial()).toBeNull();
  }
  // Its own week was over already.
  kept.set("knurl.modelTrial", JSON.stringify({ until: Date.now() - 1000 }));
  expect((await open()).currentTrial()).toBeNull();
});

it("ends after a week, with the button, and when the phone is turned off", async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 20) });
  const page = await open();
  page.startTrial();
  vi.setSystemTime(Date.now() + 7 * DAY - 1000);
  const last = await open();
  expect(last.file()).toBe(S);
  vi.setSystemTime(Date.now() + 2000);
  // Never in the middle of an evening: the page that is open goes on.
  expect(last.file()).toBe(S);
  expect((await open()).file()).toBe(page.USUAL.file);

  page.startTrial();
  page.endTrial();
  expect((await open()).file()).toBe(page.USUAL.file);

  page.startTrial();
  const { savedKey, turnedOff } = await import("./training/phone");
  turnedOff(savedKey()!);
  phone({ link: true });
  expect((await open()).file()).toBe(page.USUAL.file);

  // A clock that was years ahead when it began.
  kept.set("knurl.modelTrial", JSON.stringify({ until: Date.now() + 400 * DAY }));
  expect((await open()).file()).toBe(page.USUAL.file);
});

it("stays with one model for as long as the page is open, and the log names the one that runs", async () => {
  const before = await open();
  expect(before.file()).toBe(before.USUAL.file);
  before.startTrial();
  expect([before.file(), before.log()]).toEqual([before.USUAL.file, before.USUAL.file]);
  const page = await open();
  expect(page.log()).toBe(S);
  let told = 0;
  page.subscribeTrial(() => told++);
  page.trialFailed("download");
  expect([page.file(), page.log(), told]).toEqual([page.USUAL.file, page.USUAL.file, 1]);
  expect(page.line()).toContain("couldn&#x27;t be downloaded, so this phone uses the usual one now");
  // The next time it tries again. When it didn't start it doesn't, and still says so.
  const next = await open();
  expect(next.file()).toBe(S);
  next.trialFailed("start");
  const after = await open();
  expect(after.file()).toBe(after.USUAL.file);
  expect(after.line()).toContain("doesn&#x27;t work on this phone");
  expect(after.line(true)).not.toMatch(/<button[^>]* disabled/);
  // The button: nothing on the page says it any more, and neither does the next page.
  let heard = 0;
  after.subscribeTrial(() => heard++);
  after.stopFailedTrial();
  expect([heard, after.currentTrial(), after.line(), after.file()]).toEqual([1, null, "", after.USUAL.file]);
  expect((await open()).currentTrial()).toBeNull();
  // One that runs doesn't change while the page is open.
  after.startTrial();
  const running = await open();
  running.stopFailedTrial();
  expect(running.file()).toBe(S);
});

it("says until when under Camera settings, with a way back that isn't there during a game", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 20) });
  expect((await open()).line()).toBe("");
  (await open()).startTrial();
  const page = await open();
  expect(page.line()).toContain("This phone tries a new camera model until Thu 7 January.");
  expect([page.line(false), page.line(true)].map((html) => /<button[^>]* disabled/.test(html))).toEqual([false, true]);
});
