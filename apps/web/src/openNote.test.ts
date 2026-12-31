/** A camera page that the browser closes by itself, and what the next page says about it. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Doing, forgetOldNotes, keepOpenNote, type LostPage, plainUntil, withCardAgain } from "./openNote";

const START = 1_000_000_000_000;
let kept: Map<string, string>;
/** What only one page can hold, and who waits for it. As in a browser: a page that is gone lets go. */
let holder: object | null;
let waiting: { page: object; run: () => void }[];

const pass = () => {
  if (!holder) waiting.shift()?.run();
};
const letGo = (page: object) => {
  waiting = waiting.filter((w) => w.page !== page);
  if (holder !== page) return;
  holder = null;
  pass();
};

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  kept = new Map();
  holder = null;
  waiting = [];
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens a page. Its timers go on after `crash` in this test, so that one also stops its storage. */
async function page({ hasLocks = true } = {}) {
  const me = {};
  const lost: LostPage[] = [];
  const is = { doing: "looking" as Doing, looks: 0, visibilityState: "visible" };
  const [win, doc] = [new EventTarget(), Object.assign(new EventTarget(), is)];
  const locks = {
    request: (_: string, work: () => Promise<void> | undefined) =>
      new Promise<void>((resolve) => {
        const run = () => {
          holder = me;
          void Promise.resolve(work()).then(() => (letGo(me), resolve()));
        };
        waiting.push({ page: me, run });
        pass();
      }),
  };
  const before = setInterval;
  let timer: ReturnType<typeof setInterval> | undefined;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", hasLocks ? { locks } : {});
  vi.stubGlobal("setInterval", (work: () => void, ms: number) => (timer = before(work, ms)));
  const close = keepOpenNote(
    () => is.doing,
    () => is.looks,
    (p) => lost.push(p),
  );
  vi.stubGlobal("setInterval", before);
  await vi.advanceTimersByTimeAsync(0);
  return {
    ...{ close, lost, is },
    wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    /** The browser closes it, and tells nobody. */
    crash: async () => {
      clearInterval(timer);
      letGo(me);
      await vi.advanceTimersByTimeAsync(0);
    },
    leave: () => win.dispatchEvent(new Event("pagehide")),
    shows: (visibilityState: string) => {
      // Of this page, also when another one was opened since.
      vi.stubGlobal("document", Object.assign(doc, { visibilityState }));
      doc.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

it.each([true, false])(
  "says how long the last page was open, what it did and how often it had looked: locks %s",
  async (hasLocks) => {
    const first = await page({ hasLocks });
    expect(first.lost).toEqual([]);
    first.is.doing = "model";
    await first.wait(4000);
    first.is.doing = "looking";
    for (let i = 0; i < 190; i++) {
      first.is.looks++;
      await first.wait(100);
    }
    await first.crash();
    await vi.advanceTimersByTimeAsync(700);
    const next = await page({ hasLocks });
    expect(next.lost).toEqual([{ after: 23_000, doing: "looking", looks: 190, ago: 700, soon: 1 }]);
  },
);

it("counts the pages that went soon after they opened, and forgets them after 12 hours", async () => {
  for (const [open, soon] of [
    [26_000, 1],
    [50_000, 2],
    // Something else: it had been open for long.
    [20 * 60_000, 2],
    [10_000, 3],
  ] as const) {
    const p = await page();
    await p.wait(open);
    await p.crash();
    const next = await page();
    expect(next.lost.map((l) => l.soon)).toEqual([soon]);
    next.close();
  }
  await vi.advanceTimersByTimeAsync(12 * 3_600_000);
  const later = await page();
  await later.wait(5000);
  await later.crash();
  expect((await page()).lost.map((l) => l.soon)).toEqual([1]);
});

const HOURS = 3_600_000;
/** Pages one after another, each open for so long, and then closed by the browser. */
const lose = async (...open: number[]) => {
  for (const ms of open) {
    const p = await page();
    await p.wait(ms);
    await p.crash();
  }
  // The last one is only noticed by the page after it.
  (await page()).close();
};

it("goes on without the graphics card for 12 hours once two pages in a row went soon", async () => {
  await lose(26_000);
  expect(plainUntil()).toBeNull();
  await lose(50_000);
  const until = plainUntil();
  expect(until).toBe(Date.now() + 12 * HOURS);
  // Also when a page stays, and when another one goes: otherwise it would begin all over again.
  await lose(10 * 60_000, 5000);
  expect(plainUntil()).toBe(until);
  await vi.advanceTimersByTimeAsync(12 * HOURS);
  expect(plainUntil()).toBeNull();
  forgetOldNotes();
  expect(kept.size).toBe(0);
});

it("doesn't when a page stayed between them, or when they went late", async () => {
  await lose(26_000, 121_000, 50_000);
  expect(plainUntil()).toBeNull();
  await vi.advanceTimersByTimeAsync(13 * HOURS);
  await lose(26_000);
  const good = await page();
  await good.wait(121_000);
  good.leave();
  await good.crash();
  await lose(26_000);
  expect(plainUntil()).toBeNull();
  await lose(26_000);
  expect(plainUntil()).not.toBeNull();
});

it("tries the graphics card again when somebody wants that, and it takes two more before it goes off again", async () => {
  await lose(26_000, 26_000);
  withCardAgain();
  expect(plainUntil()).toBeNull();
  await lose(26_000);
  expect(plainUntil()).toBeNull();
  await lose(26_000);
  expect(plainUntil()).not.toBeNull();
});

it("reads what the version before this one wrote, and believes no other time", () => {
  const now = Date.now();
  kept.set("knurl.cameraLost", JSON.stringify([now - 1000, now - 500]));
  expect(plainUntil()).toBeNull();
  forgetOldNotes();
  expect(kept.size).toBe(1);
  for (const until of [now + 13 * HOURS, now - 1, "x", -1]) {
    kept.set("knurl.cameraLost", JSON.stringify({ times: [now], row: 2, until }));
    expect(plainUntil()).toBeNull();
  }
});

it("keeps nothing of that on the phone after 12 hours, also when no other page was lost", async () => {
  const p = await page();
  await p.wait(20_000);
  await p.crash();
  (await page()).close();
  expect([...kept.keys()]).toEqual(["knurl.cameraLost"]);
  await vi.advanceTimersByTimeAsync(11 * 3_600_000);
  forgetOldNotes();
  expect(kept.size).toBe(1);
  await vi.advanceTimersByTimeAsync(3_600_000);
  forgetOldNotes();
  expect(kept.size).toBe(0);
  // Whatever else is there goes at once.
  kept.set("knurl.cameraLost", '{"a":1}');
  forgetOldNotes();
  expect(kept.size).toBe(0);
});

it.each<[string, (p: Awaited<ReturnType<typeof page>>) => void]>([
  ["reloaded it, or went to another page", (p) => void p.leave()],
  ["put it away", (p) => p.shows("hidden")],
  ["turned the camera off", (p) => p.close()],
])("says nothing when somebody %s", async (_, goes) => {
  const p = await page();
  await p.wait(20_000);
  goes(p);
  expect(kept.size).toBe(0);
  // It may be closed then, and that is nobody's fault.
  if (_ === "put it away") await p.wait(60_000);
  expect(kept.size).toBe(0);
  await p.crash();
  expect((await page()).lost).toEqual([]);
});

it("keeps a note again once the page is back in view", async () => {
  const p = await page();
  await p.wait(10 * 60_000);
  p.shows("hidden");
  await p.wait(3000);
  p.shows("visible");
  await p.wait(500);
  await p.crash();
  expect((await page()).lost).toEqual([expect.objectContaining({ after: 10 * 60_000 + 3000, soon: 0 })]);
});

it("doesn't take a page in another tab for a lost one, and hears of it when that one is lost after all", async () => {
  const first = await page();
  await first.wait(3000);
  const second = await page();
  await second.wait(30_000);
  expect(second.lost).toEqual([]);
  await first.crash();
  expect(second.lost).toEqual([expect.objectContaining({ after: 33_000 })]);
  // From now on the note is about this one.
  await second.wait(1000);
  await second.crash();
  expect((await page()).lost).toEqual([expect.objectContaining({ after: 31_000 })]);
});

it("doesn't write each second once it has been open for a while", async () => {
  const p = await page();
  const writes = () =>
    (vi.spyOn(localStorage, "setItem") as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
  const start = writes();
  await p.wait(60_000);
  expect(writes() - start).toBe(60);
  await p.wait(5 * 60_000);
  const later = writes();
  await p.wait(60_000);
  expect(writes() - later).toBe(6);
});

it("goes on without a storage, and after something else was written there", async () => {
  for (const wrong of [
    "{",
    '"x"',
    '{"at":5,"seen":2,"doing":"looking","looks":1}',
    '{"at":1,"seen":2,"doing":"dances","looks":1}',
  ]) {
    kept.set("knurl.cameraOpen", wrong);
    const p = await page();
    expect(p.lost).toEqual([]);
    p.close();
  }
  const no = () => {
    throw new DOMException("no", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: no, setItem: no, removeItem: no });
  const p = await page();
  await p.wait(5000);
  p.leave();
  p.close();
  expect(p.lost).toEqual([]);
});
