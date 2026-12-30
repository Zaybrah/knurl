import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newVersionFirst, updatingNow } from "./newVersion";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A new version. `failsAfter`: it can't be installed after all, so many ms after it was found. */
function version(failsAfter?: number) {
  const worker = Object.assign(new EventTarget(), { state: "installing" });
  const fails = () => {
    worker.state = "redundant";
    worker.dispatchEvent(new Event("statechange"));
  };
  return { worker, found: () => failsAfter !== undefined && setTimeout(fails, failsAfter) };
}
/** `finds`: what the browser has after it looked for a new version, which takes it `ms`. */
function browser(
  finds: { installing?: ReturnType<typeof version>; waiting?: ReturnType<typeof version> } | Error,
  ms = 80,
  controller: object | null = {},
) {
  const registration = {
    ...{ installing: null as object | null, waiting: null as object | null },
    update: async () => {
      await new Promise((r) => setTimeout(r, ms));
      if (finds instanceof Error) throw finds;
      registration.installing = finds.installing?.worker ?? null;
      registration.waiting = finds.waiting?.worker ?? null;
      finds.installing?.found();
    },
  };
  return { controller, getRegistration: () => Promise.resolve(registration) } as unknown as ServiceWorkerContainer;
}
/** How long the camera is held up, in ms, and from when the page says that it is being updated. */
async function waits(workers: ServiceWorkerContainer | undefined) {
  const from = Date.now();
  let after: number | null = null;
  let says: number | null = null;
  void newVersionFirst(workers).then(() => (after = Date.now() - from));
  for (let ms = 0; ms < 12_000; ms += 5) {
    if (updatingNow()) says ??= Date.now() - from;
    await vi.advanceTimersByTimeAsync(5);
  }
  expect(updatingNow()).toBe(false);
  return [after, says];
}

const broken = version();
broken.worker.state = "redundant";

it.each<[string, ServiceWorkerContainer | undefined, number, number | null]>([
  ["until the browser knows that there is no new version", browser({}), 80, null],
  ["8 seconds for a new one, that loads the page again", browser({ installing: version() }), 8000, 80],
  ["also for one that is about to take over", browser({ waiting: version() }), 8000, 80],
  ["no longer for one that can't be installed", browser({ installing: version(1500) }), 1580, 80],
  ["not for one that had failed already", browser({ installing: broken }), 80, null],
  ["not longer than 2 seconds for an answer", browser({ installing: version() }, 5000), 2000, null],
  ["not without a connection", browser(new TypeError("Failed to fetch"), 5), 5, null],
  ["not on a first visit", browser({ installing: version() }, 80, null), 0, null],
  ["not in a browser without it, such as over http", undefined, 0, null],
])("waits %s", async (_, workers, ms, says) => {
  expect(await waits(workers)).toEqual([ms, says]);
});
