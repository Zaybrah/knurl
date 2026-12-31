/** Which build of ONNX Runtime a page uses: see docs/decisions/0010-builds-of-onnx-runtime.md. SHOTS=<folder> */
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
  expect(p.builds()).toEqual(["jspi"]);
  await p.ctx.close();
});

test("loads nothing while a new version of Knurl is being installed, says so, and starts when that takes too long", async ({
  browser,
}) => {
  const p = await open(browser, "");
  await p.ctx.addInitScript(() => {
    const installing = Object.assign(new EventTarget(), { state: "installing" });
    const registration = { installing, waiting: null, update: () => Promise.resolve() };
    const workers = ServiceWorkerContainer.prototype;
    Object.defineProperty(workers, "controller", { get: () => ({}) });
    workers.getRegistration = () => Promise.resolve(registration as unknown as ServiceWorkerRegistration);
  });
  const says = p.camera.getByText("Updating Knurl. The page reloads by itself in a few seconds.");
  p.forget();
  await p.camera.reload();
  await expect(says).toBeVisible();
  await expect(p.status).toHaveText("Starting");
  await noProblems(p.camera, "updating");
  await shot(p.camera, "updating-320");
  await p.camera.waitForTimeout(4000);
  await expect(says).toBeVisible();
  expect(p.builds()).toEqual([]);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await expect(says).toHaveCount(0);
  await p.ctx.close();
});

for (const [build, files] of [
  ["asyncify", "asyncify"],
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
    expect(p.builds()).toEqual(["jspi"]);
    await p.settings();
    await expect(p.line).toHaveCount(0);
    await p.ctx.close();
  });

test("goes once to the build that works everywhere when the other one is broken", async ({ browser }) => {
  let tries = 0;
  const broken = { contentType: "text/javascript", body: "throw new Error('half a file')" };
  let isBroken = true;
  const p = await open(browser, "?runtime=jspi", (ctx) =>
    ctx.route(JSPI, (r) => (tries++, isBroken ? r.fulfill(broken) : r.continue())),
  );
  await p.settings();
  await expect(p.line).toHaveText("Test of the jspi build. It didn't start, so this page uses the asyncify build.");
  const once = tries;
  await p.plays();
  expect(tries).toBe(once);
  // The broken file isn't used again.
  isBroken = false;
  await p.camera.reload();
  await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
  await p.settings();
  await expect(p.line).toHaveText("Test: this page uses the jspi build.");
  await p.ctx.close();
});

test("works without the graphics chip once the browser closed the page twice, until somebody wants it back", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await open(browser, "");
  let camera = p.camera;
  const url = camera.url();
  const status = () => camera.getByTestId("detector-status");
  const without = () => camera.getByTestId("closed-twice");
  const reminder = () =>
    camera.getByText("The camera can be slower now, so check every turn. Why? See Camera settings.");
  const experimental = () => camera.getByText("Experimental: check every turn.");
  const settings = () => camera.getByText("Camera settings", { exact: true }).click();
  /** As when there is no memory left: the page is gone, without a word to it. */
  const closed = async () => {
    // Its note says that it is open.
    await camera.waitForTimeout(1500);
    const gone = camera.waitForEvent("crash");
    void camera.goto("chrome://crash").catch(() => undefined);
    await gone;
    p.forget();
    camera = await p.ctx.newPage();
    await camera.goto(url);
    await expect(status()).toHaveText("Board found", { timeout: 30_000 });
  };
  await closed();
  expect(p.builds()).not.toContain("plain");
  await closed();
  expect(p.builds()).toEqual(["plain"]);
  await expect(reminder()).toBeVisible();
  await expect(experimental()).toHaveCount(0);
  // Where that line sends people.
  await expect(camera.getByText("Camera settings", { exact: true })).toBeInViewport({ ratio: 1 });
  await shot(camera, "closed-twice-page-320");
  await settings();
  await expect(without()).toContainText(
    /miss more darts\. When you open this page after \d\d:\d\d, it tries full speed again\./,
  );
  await noProblems(camera, "closed twice");
  await without().scrollIntoViewIfNeeded();
  await shot(camera, "closed-twice-320");
  // Also when it is loaded again. A person did that, so nothing is counted.
  await camera.reload();
  await expect(status()).toHaveText("Board found", { timeout: 30_000 });
  await settings();
  const again = without().getByRole("button", { name: "Try full speed again" });
  // Not during a game: it would cost people their turn.
  await p.tv.getByRole("button", { name: "or set one up here" }).click();
  await p.tv.getByRole("button", { name: "Start game" }).click();
  await expect(again).toBeDisabled();
  await expect(reminder()).toHaveCount(0);
  await expect(without()).toContainText("You can do this between games.");
  await p.tv.evaluate(async (code) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room: code, role: "remote" }));
    await new Promise((r) => (ws.onmessage = r));
    ws.send(JSON.stringify({ type: "game.abandon" }));
    await new Promise((r) => setTimeout(r, 300));
  }, p.code);
  await expect(again).toBeEnabled();
  p.forget();
  await again.click();
  await expect(status()).toHaveText("Board found", { timeout: 30_000 });
  await expect(without()).toHaveCount(0);
  await expect(experimental()).toBeVisible();
  expect(p.builds()).not.toContain("plain");
  await p.ctx.close();
});

test("stays with its build when there was no connection as it started", async ({ browser }) => {
  let isOff = true;
  const p = await phone(browser, {
    ...{ chose: "model", dart: false, viewport: SIZES["320x568"], query: "?runtime=jspi" },
    before: async (ctx) => void (await ctx.route(JSPI, (r) => (isOff ? r.abort() : r.continue()))),
  });
  await expect(p.status).toHaveText("Detector error", { timeout: 30_000 });
  await p.camera.getByText("Camera settings", { exact: true }).click();
  await expect(p.camera.getByTestId("runtime-build")).toHaveText("Test: this page uses the jspi build.");
  isOff = false;
  await p.camera.reload();
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.ctx.close();
});

test("doesn't try the jspi build in a browser that can't run it", async ({ browser }) => {
  const p = await open(browser, "?runtime=jspi", (ctx) =>
    ctx.addInitScript(() => delete (WebAssembly as { Suspending?: unknown }).Suspending),
  );
  expect(p.builds()).toEqual(["asyncify"]);
  await p.settings();
  await expect(p.line).toHaveText(
    "Test of the jspi build. This browser can't run it, so this page uses the asyncify build.",
  );
  await p.ctx.close();
});
