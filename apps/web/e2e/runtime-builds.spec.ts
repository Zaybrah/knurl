/** Another build of ONNX Runtime, only for a page whose address asks for it. SHOTS=<folder> */
import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { noProblems, phone, shot, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

const JSPI = /\/ort\.jspi\.bundle\.min\.mjs/;

/** The files of ONNX Runtime that the page asks for, by build. */
async function open(
  browser: Browser,
  query: string,
  before: (ctx: BrowserContext) => Promise<unknown> = async () => {},
) {
  const asked: string[] = [];
  const p = await phone(browser, {
    ...{ chose: "model", dart: false, viewport: SIZES["320x568"], query },
    before: async (ctx) => {
      ctx.on("request", (r) => {
        const file = /\/ort\/[^/]+\/([^?]+)/.exec(r.url())?.[1];
        if (file) asked.push(/jspi/.test(file) ? "jspi" : /asyncify|webgpu/.test(file) ? "asyncify" : "plain");
      });
      await before(ctx);
    },
  });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const line = p.camera.getByTestId("runtime-build");
  return {
    ...p,
    line,
    builds: () => [...new Set(asked)],
    forget: () => (asked.length = 0),
    settings: () => p.camera.getByText("Camera settings", { exact: true }).click(),
    /** A dart counts, and once it is out it is the next player's turn. */
    plays: async () => {
      await p.start();
      await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
      await putDart(p.camera, true);
      await expect(p.tv.getByTestId("score-0")).toHaveText("451", { timeout: 15_000 });
    },
  };
}

test("uses the usual build, and downloads no other one", async ({ browser }) => {
  const p = await open(browser, "");
  await p.settings();
  await expect(p.line).toHaveCount(0);
  await p.plays();
  expect(p.builds()).toEqual(["asyncify"]);
  await p.ctx.close();
});

for (const [build, files] of [
  ["jspi", "jspi"],
  ["plain", "plain"],
] as const)
  test(`counts with the ${build} build when the address asks for it, and says so, for that one page`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const p = await open(browser, `?runtime=${build}`);
    expect(p.builds()).toEqual([files]);
    await p.settings();
    await expect(p.line).toHaveText(`Test: this page uses the ${build} build.`);
    await p.line.scrollIntoViewIfNeeded();
    await noProblems(p.camera, "a test build");
    await shot(p.camera, `build-${build}-320`);
    await p.plays();
    // Another page has the usual one again.
    p.forget();
    await p.camera.goto(p.camera.url().replace(/\?.*/, ""));
    // It opened in the middle of a turn, so that one is left to people.
    await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
    expect(p.builds()).toEqual(["asyncify"]);
    await p.settings();
    await expect(p.line).toHaveCount(0);
    await p.ctx.close();
  });

test("goes to the usual build once when the other one doesn't load", async ({ browser }) => {
  let tries = 0;
  const p = await open(browser, "?runtime=jspi", (ctx) => ctx.route(JSPI, (r) => (tries++, r.abort())));
  await p.settings();
  await expect(p.line).toHaveText(
    "Test of the jspi build. It didn't start, so this page uses the usual one (asyncify).",
  );
  // The service worker also asks the browser whether it kept the file.
  const once = tries;
  expect(once).toBeLessThanOrEqual(2);
  await p.plays();
  expect(tries).toBe(once);
  await p.ctx.close();
});

test("goes to the usual build when the other one stops working in the middle of a game", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await open(browser, "?runtime=jspi", (ctx) =>
    ctx.route(JSPI, (route) => {
      const url = new URL(route.request().url());
      if (url.search) return route.continue();
      const real = JSON.stringify(`${url.href}?real`);
      return route.fulfill({
        contentType: "text/javascript",
        body: `import { InferenceSession } from ${real};
          export * from ${real};
          const { prototype } = InferenceSession, { run } = prototype;
          let failed = false;
          prototype.run = function (...a) {
            if (failed) for (;;);
            failed = !!window.breaks;
            return failed ? Promise.reject(new Error("memory access out of bounds")) : run.apply(this, a);
          };`,
      });
    }),
  );
  await p.plays();
  await p.camera.evaluate(() => void Object.assign(window, { breaks: true }));
  await p.settings();
  await expect(p.line).toHaveText(
    "Test of the jspi build. It stopped working, so this page uses the usual one (asyncify).",
    { timeout: 15_000 },
  );
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(3000);
  // The dart that is still there doesn't count again.
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await putDart(p.camera, false);
  await expect(p.tv.locator(".tv-state")).toHaveText("Dart 1 of 3", { timeout: 15_000 });
  await p.ctx.close();
});

test("doesn't try the jspi build in a browser that can't run it", async ({ browser }) => {
  const p = await open(browser, "?runtime=jspi", (ctx) =>
    ctx.addInitScript(() => delete (WebAssembly as { Suspending?: unknown }).Suspending),
  );
  expect(p.builds()).toEqual(["asyncify"]);
  await p.settings();
  await expect(p.line).toHaveText(
    "Test of the jspi build. This browser can't run it, so this page uses the usual one (asyncify).",
  );
  await p.ctx.close();
});
