/** The camera model runs in a worker on a phone without WebGPU, and in the page when that doesn't work. */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { phone } from "./camera-phone";
import { putDart } from "./drawn-dart";

/** A phone that opens the camera page once `before` is done, in a room with a game. */
async function start(browser: Browser, before: (camera: Page) => Promise<void> = () => Promise.resolve()) {
  const p = await phone(browser, { dart: false });
  const reports: string[] = [];
  p.camera.on("request", (r) => r.url().endsWith("/api/client-errors") && reports.push(r.postData() ?? ""));
  await p.start();
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await before(p.camera);
  await p.camera.evaluate(() => localStorage.setItem("knurl.cameraSource", "model"));
  await p.camera.reload();
  const workers = () => p.camera.workers().filter((w) => w.url().includes("modelWorker"));
  /** Darts out, a new one, and it counts. */
  const counts = async (left: string, timeout = 20_000) => {
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-0").or(p.tv.getByTestId("score-1")).filter({ hasText: left })).toHaveCount(1, {
      timeout,
    });
  };
  return { ...p, reports, workers, counts };
}

test("counts darts in a worker, and says nothing about it", async ({ browser }) => {
  const p = await start(browser);
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  expect(p.workers()).toHaveLength(1);
  await p.counts("451");
  // Another page of the app: the model goes, and comes back with the camera.
  await p.camera.evaluate((code) => {
    history.pushState(null, "", `/r/${code}/remote`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, p.code);
  await expect(p.status).toHaveCount(0);
  await expect.poll(() => p.workers().length).toBe(0);
  await p.camera.goBack();
  // Its dart is still in the board, and the turn has one already.
  await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
  expect(p.workers()).toHaveLength(1);
  expect(p.reports).toEqual([]);
  await p.ctx.close();
});

test("says nothing when someone leaves the page while the model loads", async ({ browser }) => {
  const p = await start(browser, async (camera) => void (await instead(camera, "setInterval(() => {}, 1000);")));
  await expect.poll(() => p.workers().length + p.camera.workers().length).toBeGreaterThan(0);
  await p.camera.evaluate((code) => {
    history.pushState(null, "", `/r/${code}/remote`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, p.code);
  await expect(p.status).toHaveCount(0);
  await expect.poll(() => p.camera.workers().length).toBe(0);
  await p.camera.waitForTimeout(1000);
  expect(p.reports).toEqual([]);
  await p.ctx.close();
});

test("never gives a dart to the next player when someone presses Next during the look that finds it", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  // Every look takes a while longer, as on a slow phone.
  const p = await start(browser, async (camera) => {
    await camera.addInitScript(() => {
      const page = Object.assign(window, { asked: 0 });
      const Real = window.Worker;
      type Heard = ((e: MessageEvent<{ out?: object }>) => void) | null;
      window.Worker = class extends Real {
        override set onmessage(heard: Heard) {
          super.onmessage = (e: MessageEvent<{ out?: object }>) =>
            void (e.data.out ? setTimeout(() => heard?.(e), 700) : heard?.(e));
        }
        override postMessage(ask: { type: string }) {
          if (ask.type === "run") page.asked++;
          super.postMessage(ask);
        }
      };
    });
  });
  const asked = () => p.camera.evaluate(() => (window as unknown as { asked: number }).asked);
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  const next = remote.getByRole("button", { name: "Next player" });
  await expect(next).toBeEnabled();
  await expect(p.status).toHaveText("Counting darts", { timeout: 40_000 });
  await putDart(p.camera, true);
  // The camera gives ten pictures a second, so the first look after this one has the dart in it.
  await p.camera.waitForTimeout(250);
  const before = await asked();
  await expect.poll(asked, { intervals: [20] }).toBeGreaterThan(before);
  await next.click();
  await expect(p.tv.getByTestId("current-player")).toHaveText("Player 2");
  expect(await asked(), "the answer to that look came after Next").toBe(before + 1);
  // It stays in the board for more than three looks.
  await p.camera.waitForTimeout(6000);
  expect(await asked()).toBeGreaterThan(before + 4);
  for (const player of [0, 1]) await expect(p.tv.getByTestId(`score-${player}`)).toHaveText("501");
  // The next player's own dart counts.
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(8000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 15_000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await p.ctx.close();
});

test("runs in the page when a test asks for it, to compare the two", async ({ browser }) => {
  const p = await start(browser, async (camera) => {
    await camera.addInitScript(() => void Object.assign(globalThis, { knurlModelInPage: true }));
  });
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  await p.counts("451");
  expect(p.camera.workers()).toEqual([]);
  expect(p.reports).toEqual([]);
  await p.ctx.close();
});

test("runs in a worker behind a proxy with strict security headers", async ({ browser }) => {
  // As docs/self-hosting.md says.
  const policy = [
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'",
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws:",
  ].join("; ");
  let files = 0;
  const p = await start(browser, async (camera) => {
    // The page then comes from Playwright, and Chromium asks before that connects to a server on this computer.
    await camera.context().grantPermissions(["camera", "local-network-access"]);
    // The service worker would answer with the files from before.
    await camera.evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const key of await caches.keys()) await caches.delete(key);
    });
    await camera.addInitScript(() => {
      navigator.serviceWorker.register = () => Promise.reject(new Error("not in this test"));
    });
    await camera.route(/\/(r|assets|ort)\//, async (route) => {
      const response = await route.fetch();
      files++;
      await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } });
    });
  });
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  expect(p.workers()).toHaveLength(1);
  await p.counts("451");
  expect(files).toBeGreaterThan(4);
  // The policy is there: a script that isn't in a file doesn't run.
  expect(
    await p.camera.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.ran = true";
      document.body.append(script);
      return "ran" in window;
    }),
  ).toBe(false);
  expect(p.reports.filter((r) => r.includes("Camera model"))).toEqual([]);
  await p.ctx.close();
});

// Not with a route: the service worker has the file of the real one.
const instead = (camera: Page, script: string | null) =>
  camera.addInitScript((text) => {
    const Real = window.Worker;
    const url = text === null ? "/assets/gone.js" : URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    window.Worker = function (_: string, options: WorkerOptions) {
      return new Real(url, options);
    } as unknown as typeof Worker;
  }, script);
for (const [what, before] of Object.entries({
  "its file is gone": (camera: Page) => instead(camera, null),
  "it never says a word": (camera: Page) => instead(camera, "setInterval(() => {}, 1000);"),
  "it can't run the model": (camera: Page) =>
    instead(camera, "onmessage = ({ data }) => postMessage({ type: 'failed', id: data.id, error: 'no memory' });"),
  "the browser has no workers": (camera: Page) =>
    camera.addInitScript(() => void Object.defineProperty(window, "Worker", { value: undefined })),
}))
  test(`starts in the page when ${what}, and reports it`, async ({ browser }) => {
    test.setTimeout(90_000);
    const p = await start(browser, async (camera) => void (await before(camera)));
    await expect(p.status).toHaveText("Counting darts", { timeout: 45_000 });
    await p.counts("451");
    expect(p.reports).toHaveLength(1);
    expect(p.reports[0]).toContain("Camera model: starting the model in a worker failed (wasm)");
    await p.ctx.close();
  });

for (const [what, stop] of Object.entries({
  crashes: (): void => {
    setTimeout(() => {
      throw new Error("out of memory");
    });
  },
  "goes away without a word": (): void => (globalThis as unknown as { close: () => void }).close(),
}))
  test(`goes on in the page when the worker ${what} during a game`, async ({ browser }) => {
    test.setTimeout(90_000);
    const p = await start(browser);
    await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
    await p.counts("451");
    await p.workers()[0]!.evaluate(stop);
    await putDart(p.camera, false);
    // Never "Counting darts" while nothing looks, for longer than it takes to notice a camera that stands still.
    if (what.includes("without a word")) {
      await expect(p.status).toHaveText("Camera paused", { timeout: 6000 });
      expect(await p.tv.getByTestId("current-player").textContent()).toBe("Player 1");
    }
    // The darts that were taken out in the meantime are out, and the next one is for the next player.
    await expect(p.tv.getByTestId("current-player")).toHaveText("Player 2", { timeout: 40_000 });
    await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");
    expect(p.workers()).toEqual([]);
    expect(p.reports).toHaveLength(1);
    expect(p.reports[0]).toContain("Camera model: running the model in a worker failed (wasm)");
    await p.ctx.close();
  });
