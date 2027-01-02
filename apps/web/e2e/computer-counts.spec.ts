/**
 * A computer that looks at the pictures of a camera phone during a real game, with the real pages on both sides. The stand-in
 * model sees a dart in the bull when the middle of the picture is light. SHOTS=<folder>
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { noProblems, phone } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { fakeModel } from "./fake-model";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/computer-counts-${name}.png` });
};

/** The phone as small as they come, and with `size` on its side. `at`: what has to be in view. */
const small = async (page: Page, name: string, at?: Locator, size = { width: 320, height: 568 }) => {
  const was = page.viewportSize()!;
  await page.setViewportSize(size);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(true);
  await at?.scrollIntoViewIfNeeded();
  await shot(page, `${name}-${size.width}`);
  await page.setViewportSize(was);
};
const ON_ITS_SIDE = { width: 667, height: 320 };

test("counts for a phone that said yes, and the phone goes on when it stops without a word", async ({
  browser,
  playwright,
}) => {
  test.setTimeout(180_000);
  const p = await phone(browser, { chose: "model", dart: false });
  /** A browser of its own, so that it can stop without the phone. */
  const pcs = await playwright.chromium.launch();
  const ctx = await pcs.newContext({ baseURL: test.info().project.use.baseURL!, serviceWorkers: "block" });
  await ctx.route("**/models/*.onnx", (route) =>
    route.fulfill({
      ...{ status: 200, contentType: "application/octet-stream" },
      body: Buffer.from(fakeModel({ dart: "drawn", blinded: true, small: true })),
    }),
  );
  /** `kept`: what the tab had before, as when a browser brings it back. */
  const open = async (kept: string | null = null) => {
    const page = await ctx.newPage();
    await page.addInitScript((key) => {
      if (key && !sessionStorage.getItem("knurl.countKey")) sessionStorage.setItem("knurl.countKey", key);
    }, kept);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/r/${p.code}/scoreboard?counts`);
    return page;
  };
  let pc = await open();
  const here = () => pc.getByTestId("counts-here");
  await expect(here()).toContainText(/^Computer \d\d/, { timeout: 30_000 });
  const number = /Computer (\d\d)/.exec((await here().textContent())!)![1]!;
  const looks = async () => Number(/· (\d+) pictures/.exec((await here().textContent())!)![1]);

  // The phone asks by itself, on the page that was open already.
  const question = p.camera.getByTestId("count-question");
  const settings = p.camera.getByTestId("camera-settings");
  const summary = p.camera.locator("[data-testid=camera-settings] > summary");
  const line = p.camera.getByTestId("where-line");
  const sign = p.camera.getByTestId("who-sign");
  /** For the first moment the buttons do nothing. */
  const says = async (answer: "Yes" | "No") => {
    await expect(question.first()).toBeVisible();
    await p.camera.waitForTimeout(800);
    await question.first().getByRole("button", { name: answer }).click();
    await expect(question).toHaveCount(0);
  };
  await expect(question.getByText(`Let computer ${number} count the darts?`)).toBeVisible();
  await question.getByRole("button", { name: "Yes" }).click();
  await expect(question).toBeVisible();
  await noProblems(p.camera, "the question");
  await small(p.camera, "question");
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  // The one about the 20 goes first: until somebody answers it, no dart counts. So it has to be in view.
  await p.ctx.addInitScript(() =>
    Object.assign(window, { doubtsTwenty: sessionStorage.getItem("e2e.doubts") === "yes" }),
  );
  const was = p.camera.viewportSize()!;
  for (const [width, height] of [
    [320, 568],
    [390, 844],
  ] as const) {
    await p.camera.setViewportSize({ width, height });
    await p.camera.evaluate(() => sessionStorage.setItem("e2e.doubts", "yes"));
    await p.camera.reload();
    await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
    await expect(question).toHaveCount(0);
    for (const answer of [
      p.camera.getByRole("button", { name: "20", exact: true }),
      p.camera.getByRole("button", { name: "Another number" }),
    ])
      await expect(answer).toBeInViewport({ ratio: 1 });
    await shot(p.camera, `the-20-first-${width}`);
  }
  await p.camera.setViewportSize(was);
  await p.camera.evaluate(() => sessionStorage.setItem("e2e.doubts", "no"));
  await p.camera.reload();
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  for (const answer of ["Yes", "No"]) await expect(question.getByRole("button", { name: answer })).toBeInViewport();
  await says("Yes");
  await expect(p.camera.getByTestId("computer-said")).toHaveText(
    `Computer ${number} counts during games. If it stops, this phone goes on.`,
    { timeout: 20_000 },
  );
  await small(p.camera, "said");
  await expect(here()).toContainText("1 phone");
  await summary.click();
  await expect(settings.getByLabel(`On computer ${number}`)).toBeChecked();
  await noProblems(p.camera, "the computer is chosen");
  await small(p.camera, "chosen-computer", settings.getByTestId("where-it-counts"));
  // No picture before the game.
  await p.camera.waitForTimeout(1500);
  expect(await looks()).toBe(0);
  await expect(sign).toHaveCount(0);
  await summary.click();

  await p.start();
  const by = (who: string) => expect(sign).toHaveAttribute("data-by", who, { timeout: 20_000 });
  const score = p.tv.getByTestId("score-0");
  await by("computer");
  await expect(p.status).toHaveText("Counting darts");
  await expect.poll(looks).toBeGreaterThan(5);
  await putDart(p.camera, true);
  await expect(score).toHaveText("451");
  await noProblems(p.camera, "the computer looks");
  await expect(sign).toContainText(`Computer ${number}`);
  await small(p.camera, "computer-looks");
  await small(p.camera, "computer-looks", undefined, ON_ITS_SIDE);
  // Miss and Darts out are in view, without scrolling.
  await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeInViewport();
  if (process.env.SHOTS) {
    await summary.click();
    await settings.getByText("Show on the TV").click();
    await summary.click();
    await expect(p.camera.getByTestId("on-tv-sign")).toBeVisible();
    await p.camera.evaluate(() => scrollTo(0, 0));
    await small(p.camera, "with-on-tv");
  }
  await shot(pc, "computer");

  // Its browser stops at once, with a dart in the board.
  const kept = await pc.evaluate(() => sessionStorage.getItem("knurl.countKey"));
  await pc.goto("chrome://crash").catch(() => undefined);
  await by("phone");
  await expect(line).toContainText(`Computer ${number} is gone, so this phone counts.`);
  await p.camera.waitForTimeout(2000);
  // That dart isn't new to the phone.
  await expect(score).toHaveText("451");
  await expect(sign).toContainText("Phone counts");
  await small(p.camera, "phone-looks");
  // And the turn goes on.
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(2000);
  // The next turn is of the other player, and the phone sees that dart by itself.
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451");
  await expect(score).toHaveText("451");
  await putDart(p.camera, false);

  // It comes back with the same yes.
  pc = await open(kept);
  await expect(here()).toContainText(`Computer ${number}`, { timeout: 30_000 });
  await by("computer");
  const before = await looks();
  await expect.poll(looks).toBeGreaterThan(before);

  // In the middle of the game somebody wants it on the phone.
  await summary.click();
  await settings.getByLabel("On this phone").click();
  await expect(sign).toHaveCount(0);
  await expect(here()).toContainText("No phone yet");
  const last = await looks();
  await p.camera.waitForTimeout(1500);
  expect(await looks()).toBe(last);
  await expect(p.status).toHaveText("Counting darts");
  await small(p.camera, "chosen-phone", settings.getByTestId("where-it-counts"));

  // And then on the computer after all, with the same question.
  await settings.getByLabel(`On computer ${number}`).click();
  await expect(settings.getByLabel("On this phone")).toBeChecked();
  await noProblems(p.camera, "the question under the settings");
  await says("Yes");
  await expect(settings.getByLabel(`On computer ${number}`)).toBeChecked();
  await by("computer");

  await here().getByRole("button", { name: "Stop" }).click();
  await expect(here()).toHaveText("Stopped. To start again, load this page again.");
  await expect(line).toHaveText(`Counting was stopped on computer ${number}. This phone counts.`);
  await expect(sign).toHaveCount(0);
  await expect(p.status).toHaveText("Counting darts");
  await ctx.close();
  await pcs.close();
});
