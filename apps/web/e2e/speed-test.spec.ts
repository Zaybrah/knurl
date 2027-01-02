/**
 * /speed-test: how long a look takes with each network, one in each page load. The stand-in networks are tiny, and this
 * browser has no graphics chip, so it only measures in full and on the processor. SHOTS=<folder> saves screenshots.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";

test.use({ viewport: { width: 320, height: 568 }, serviceWorkers: "block" });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/speed-${name}-320.png`, fullPage: true });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state} fits`).toBe(true);
};

test("measures one network in each page load, goes on after the page closed, and sends nothing", async ({ page }) => {
  test.setTimeout(90_000);
  const body = Buffer.from(fakeModel());
  const asked: string[] = [];
  const sent: string[] = [];
  page.on("request", (r) => void (r.method() === "GET" ? undefined : sent.push(r.url())));
  let secondHangs = true;
  await page.route("**/models/*.onnx", async (route) => {
    const file = route.request().url().split("/").at(-1)!;
    asked.push(file);
    // The second one never comes: it stands for a network with which the browser closes the page.
    if (file.includes("908") && secondHangs) return;
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
  await page.goto("/speed-test");
  await expect(page.getByText("It downloads about 149 MB. Use Wi-Fi.")).toBeVisible();
  await expect(page.getByText("This browser doesn't use a graphics chip here.")).toBeVisible();
  await expect(
    page.getByText("This page can close, and other pages with pictures can stop for a moment."),
  ).toBeVisible();
  await noProblems(page, "before");
  await shot(page, "before");
  // The service worker would load it for everyone.
  expect(await (await page.request.get("/sw.js")).text()).not.toMatch(/assets\/SpeedTest/);
  // Nothing is downloaded before somebody starts it.
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
  await page.getByRole("button", { name: "Start", exact: true }).click();

  const times = page.getByRole("region", { name: "What it measured" });
  const line = (name: string) => times.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
  await expect(page.getByText("2 of 4: B2, full")).toBeVisible({ timeout: 30_000 });
  await expect(line("Now, full")).toContainText(/\d+ ms, slowest 1 in 10: \d+ ms/);
  await expect.poll(() => asked).toEqual(["knurl-darts-0.0.902.onnx", "knurl-darts-0.0.908.onnx"]);
  await noProblems(page, "measuring");
  await shot(page, "measuring");
  secondHangs = false;
  await page.reload();
  await expect(line("B2, full")).toContainText("the page was closed");
  await expect(page.getByText("3 of 4: Large, full")).toBeVisible();
  // To the end by itself, with each of the others once.
  await expect(page.getByRole("button", { name: "Start again" })).toBeVisible({ timeout: 40_000 });
  expect(asked.map((f) => f.slice(16, 19))).toEqual(["902", "908", "906", "902"]);
  await expect(line("Now, full, again")).toContainText(" ms, slowest");
  const report = page.locator(".speed-test__report");
  await expect(report).toContainText("WebGPU: no, on the processor · half precision: no");
  await expect(report).toContainText("B2, full: the page was closed");
  await expect(page.getByText("Nothing was sent. Copy the numbers, and send them to whoever asked you.")).toBeVisible();
  await page.getByText("What is copied").click();
  await noProblems(page, "at the end");
  await shot(page, "end");
  // What was measured stays, and a load starts nothing by itself any more.
  await page.reload();
  await expect(report).toContainText("Large, full: ");
  await page.waitForTimeout(3500);
  expect(asked).toHaveLength(4);
  expect(sent).toEqual([]);

  // Somebody stops halfway, and goes on later.
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(page.getByText("2 of 4: B2, full")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Go on with B2, full" })).toBeVisible();
});

test("says when the numbers would be no good, keeps to one build, and says when it can't start", async ({ page }) => {
  // As after the browser closed the camera page twice (see openNote.ts).
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem("knurl.cameraLost", JSON.stringify({ times: [now], row: 2, until: now + 3_600_000 }));
  });
  await page.goto("/speed-test");
  const noGood = page.getByText("If you start now, the numbers are no good.");
  await expect(noGood).toBeVisible();
  await noProblems(page, "without the chip");
  await shot(page, "closed-twice");
  // Only the first one comes, so the others stay at their download.
  const body = Buffer.from(fakeModel());
  await page.route("**/models/*.onnx", async (route) => {
    if (route.request().url().includes("902"))
      await route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
  const withChip = /\/speed-test\?runtime=jspi$/;
  await page.getByRole("link", { name: "Open this page with the graphics chip" }).click();
  await expect(page).toHaveURL(withChip);
  await expect(page.getByText("It downloads about")).toBeVisible();
  await expect(noGood).toBeHidden();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("2 of 4: B2, full")).toBeVisible({ timeout: 30_000 });
  // Not in the pause before it: then the second one hasn't begun yet, and isn't skipped.
  await expect(page.getByText("Downloading")).toBeVisible();
  // Opened again from a chat, without the build in the address: it goes on with the one that it began with.
  await page.goto("/speed-test");
  await expect(page).toHaveURL(withChip, { timeout: 15_000 });
  await expect(page.getByText("3 of 4: Large, full")).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Go on with Large, full" })).toBeVisible();
  // The same with the button.
  await page.goto("/speed-test");
  await expect(noGood).toBeVisible();
  await page.getByRole("button", { name: "Go on with Large, full" }).click();
  await expect(page).toHaveURL(withChip);
  await expect(page.getByText("3 of 4: Large, full")).toBeVisible();
  // A browser that lets a site save nothing.
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("This browser doesn't let Knurl save anything");
  await noProblems(page, "with a blocked storage");
  await shot(page, "blocked");
});

test("uses more cores of the processor, with one network in each load", async ({ page }) => {
  const body = Buffer.from(fakeModel());
  await page.route("**/models/*.onnx", (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body }),
  );
  let threads = 0;
  page.on("worker", () => void threads++);
  await page.goto("/speed-test?cores");
  await expect(page.getByText("with one, two and four of its cores")).toBeVisible();
  await expect(page.getByText("It downloads about 48 MB. Use Wi-Fi.")).toBeVisible();
  await noProblems(page, "before the cores");
  await shot(page, "cores-before");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start again" })).toBeVisible({ timeout: 40_000 });
  const times = page.getByRole("region", { name: "What it measured" }).getByRole("listitem");
  await expect(times).toHaveText([/^1 core\d+ ms/, /^2 cores\d+ ms/, /^4 cores\d+ ms/, /^1 core, again\d+ ms/]);
  // The other threads are workers of the page: none, one, three and none.
  expect(threads).toBe(4);
  await shot(page, "cores-end");
  // The other measurement has a page of its own.
  await page.goto("/speed-test");
  await expect(page.getByText("with three camera models")).toBeVisible();
  await expect(times).toHaveCount(0);
});

test("measures only the one of now and B2, for who measured the others already", async ({ page }) => {
  const body = Buffer.from(fakeModel());
  const asked: string[] = [];
  await page.route("**/models/*.onnx", async (route) => {
    asked.push(route.request().url().slice(-8, -5));
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
  await page.goto("/speed-test?b2");
  await expect(page.getByText("with two camera models: the one of now, and a newer one")).toBeVisible();
  await expect(page.getByText("It downloads about 53 MB. Use Wi-Fi.")).toBeVisible();
  await noProblems(page, "before B2");
  await shot(page, "b2-before");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start again" })).toBeVisible({ timeout: 40_000 });
  expect(asked).toEqual(["902", "908", "902"]);
  await expect(page.getByText("Half precision isn't possible here.")).toBeVisible();
  await shot(page, "b2-end");
});

test.describe("with the service worker", () => {
  test.use({ serviceWorkers: "allow" });
  test("only this page is apart from other sites, also on a phone that has Knurl", async ({ page, request }) => {
    const isApart = () => page.evaluate(() => crossOriginIsolated);
    const { code } = (await (await request.post("/api/rooms")).json()) as { code: string };
    const others = ["/", `/r/${code}/camera`, `/r/${code}/scoreboard`, "/send-darts", "/privacy"];
    for (const isKept of [false, true]) {
      for (const path of others) {
        await page.goto(path);
        expect(await isApart(), path).toBe(false);
      }
      await page.goto("/speed-test");
      expect(await isApart(), isKept ? "kept" : "new").toBe(true);
      await page.goto("/");
      // From now on the pages come from what the phone keeps.
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    }
  });
});
