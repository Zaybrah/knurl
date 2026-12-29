/** ONNX Runtime itself breaks during a game: the page loads it anew, and nobody has to do anything. SHOTS=<folder> */
import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

interface Broken {
  /** What went wrong in the first one, the one after it and so on. */
  breaks?: (string | null)[];
  /** What each of them started a model with. */
  providers?: string[][];
  /** Every status that the page showed. */
  shown?: string[];
}

/** Each ONNX Runtime that the page loads breaks once the page says so. `slow`: how long the ones after the first take to load. */
async function breakable(ctx: BrowserContext, slow: number) {
  const net = { loads: 0, tries: 0, isGone: false };
  await ctx.route(/\/ort\.webgpu\.bundle\.min\.mjs/, async (route) => {
    const url = new URL(route.request().url());
    if (url.search) return route.continue();
    net.tries++;
    if (net.isGone) return route.abort();
    const nth = net.loads++;
    if (nth > 0) await new Promise((r) => setTimeout(r, slow));
    // The page makes a copy with another address, so this can't be a relative one.
    const real = JSON.stringify(`${url.href}?real${nth}`);
    await route.fulfill({
      contentType: "text/javascript",
      body: `import { InferenceSession } from ${real};
        export * from ${real};
        const { prototype } = InferenceSession, { run } = prototype, create = InferenceSession.create.bind(InferenceSession);
        InferenceSession.create = (model, options) => {
          ((window.providers ??= [])[${nth}] ??= []).push(...options.executionProviders);
          return create(model, options);
        };
        let failed = false;
        prototype.run = function (...a) {
          const how = window.breaks?.[${nth}];
          if (how === "hangs") return new Promise(() => {});
          // As it really is on a graphics card: the run after one that failed never comes back.
          if (failed) for (;;);
          failed = !!how;
          return how ? Promise.reject(new Error("memory access out of bounds")) : run.apply(this, a);
        };`,
    });
  });
  return net;
}

async function start(browser: Browser, slow = 0) {
  let net!: Awaited<ReturnType<typeof breakable>>;
  const p = await phone(browser, {
    ...{ chose: "model", dart: false, viewport: SIZES["320x568"] },
    before: async (ctx) => void (net = await breakable(ctx, slow)),
  });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(1500);
  await p.camera.evaluate(() => {
    const page = window as unknown as Broken;
    const status = () => document.querySelector("[data-testid=detector-status]")?.textContent ?? "";
    page.shown = [status()];
    new MutationObserver(() => {
      if (page.shown!.at(-1) !== status()) page.shown!.push(status());
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  return {
    ...p,
    net,
    breaks: (...all: string[]) => p.camera.evaluate((breaks) => void Object.assign(window, { breaks }), all),
    asks: <K extends keyof Broken>(what: K) => p.camera.evaluate((k) => (window as unknown as Broken)[k], what),
    state: p.tv.locator(".tv-state"),
    score: (player: number) => p.tv.getByTestId(`score-${player}`),
  };
}

for (const how of ["fails", "hangs"])
  test(`goes on counting by itself when a look ${how}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const p = await start(browser);
    await putDart(p.camera, true);
    await expect(p.score(0)).toHaveText("451");
    const reported = p.camera.waitForRequest(
      (r) => r.url().endsWith("/api/client-errors") && r.postData()!.includes("loaded anew"),
      { timeout: 60_000 },
    );
    await p.breaks(how);
    await reported;
    await expect.poll(() => p.net.loads).toBe(2);
    // The dart that is still there doesn't count again, and once it is out the turn is over.
    await p.camera.waitForTimeout(4000);
    await expect(p.status).toHaveText("Counting darts");
    await expect(p.score(0)).toHaveText("451");
    await expect(p.state).toHaveText("Dart 2 of 3");
    await putDart(p.camera, false);
    await expect(p.state).toHaveText("Dart 1 of 3", { timeout: 15_000 });
    await p.camera.waitForTimeout(5000);
    await putDart(p.camera, true);
    await expect(p.score(1)).toHaveText("451", { timeout: 15_000 });
    expect(await p.asks("shown")).not.toContain("Detector error");
    await p.ctx.close();
  });

test("counts a dart that lands while everything is loaded anew, once", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser, 2000);
  await p.breaks("fails");
  await expect.poll(() => p.net.loads).toBe(2);
  await p.camera.waitForTimeout(500);
  await putDart(p.camera, true);
  await p.camera.waitForTimeout(700);
  await expect(p.score(0)).toHaveText("501");
  await expect(p.score(0)).toHaveText("451", { timeout: 10_000 });
  await p.camera.waitForTimeout(3000);
  await expect(p.score(0)).toHaveText("451");
  await expect(p.state).toHaveText("Dart 2 of 3");
  expect(await p.asks("shown")).toEqual(["Counting darts"]);
  await p.ctx.close();
});

test("waits for the connection when the browser hasn't kept the files", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser);
  p.net.isGone = true;
  await p.breaks("fails");
  await expect(p.status).toHaveText("Detector error", { timeout: 15_000 });
  await expect.poll(() => p.net.tries, { timeout: 30_000 }).toBeGreaterThan(3);
  p.net.isGone = false;
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await putDart(p.camera, true);
  await expect(p.score(0)).toHaveText("451", { timeout: 15_000 });
  expect(p.net.loads).toBe(2);
  await p.ctx.close();
});

test("uses only the processor when it breaks again, and after that people can still tap", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser);
  await p.breaks("fails", "fails");
  await expect.poll(() => p.net.loads, { timeout: 15_000 }).toBe(3);
  await putDart(p.camera, true);
  await expect(p.score(0)).toHaveText("451", { timeout: 15_000 });
  await expect(p.status).toHaveText("Counting darts");
  expect((await p.asks("providers"))![2]).toEqual(["wasm"]);

  await p.breaks("fails", "fails", "fails");
  await expect(p.status).toHaveText("Detector error", { timeout: 15_000 });
  await p.camera.waitForTimeout(5000);
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/breaks-for-good-320.png` });
  expect(p.net.loads).toBe(3);
  await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(p.state).toHaveText("Dart 3 of 3");
  await p.ctx.close();
});
