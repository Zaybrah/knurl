import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newVersionFirst } from "./newVersion";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** `finds`: what the browser has after it looked for a new version, which takes it `ms`. */
function browser(finds: object | Error, ms = 80, controller: object | null = {}) {
  const registration = {
    update: async () => {
      await new Promise((r) => setTimeout(r, ms));
      if (finds instanceof Error) throw finds;
      Object.assign(registration, finds);
    },
  };
  return { controller, getRegistration: () => Promise.resolve(registration) } as unknown as ServiceWorkerContainer;
}
/** How long the camera is held up, in ms. */
async function waits(workers: ServiceWorkerContainer | undefined) {
  const from = Date.now();
  let after: number | null = null;
  void newVersionFirst(workers).then(() => (after = Date.now() - from));
  await vi.advanceTimersByTimeAsync(10_000);
  return after;
}

it.each<[string, ServiceWorkerContainer | undefined, number]>([
  ["until the browser knows that there is no new version", browser({ installing: null, waiting: null }), 80],
  ["for a new one, that loads the page again", browser({ installing: {} }), 2000],
  ["for one that is about to take over", browser({ installing: null, waiting: {} }), 2000],
  ["not longer than 2 seconds for an answer", browser({}, 60_000), 2000],
  ["not without a connection", browser(new TypeError("Failed to fetch"), 5), 5],
  ["not on a first visit", browser({ installing: {} }, 80, null), 0],
  ["not in a browser without it, such as over http", undefined, 0],
])("waits %s", async (_, workers, ms) => {
  expect(await waits(workers)).toBe(ms);
});
