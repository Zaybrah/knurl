/**
 * A computer that looks at the pictures of a camera phone during a real game, with the real pages on both sides. The stand-in
 * model sees a dart in the bull when the middle of the picture is light. SHOTS=<folder>
 */
import { expect, test, type Page } from "@playwright/test";
import { noProblems, phone } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { fakeModel } from "./fake-model";
import { expectOpen } from "./helpers";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/computer-counts-${name}.png` });
};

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

  // Without that in its address the phone says nothing about it.
  await expect(p.camera.getByTestId("computer")).toHaveCount(0);
  await p.camera.goto(`/r/${p.code}/camera?computer=${number}`);
  await expectOpen(p.camera);
  const panel = p.camera.getByTestId("computer");
  await expect(panel.getByText(`Let computer ${number} count the darts?`)).toBeVisible();
  await noProblems(p.camera, "the question");
  await shot(p.camera, "question");
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await panel.getByRole("button", { name: "Yes" }).click();
  await expect(panel).toContainText(`During a game computer ${number} does`, { timeout: 20_000 });
  await expect(here()).toContainText("1 phone");
  // No picture before the game.
  await p.camera.waitForTimeout(1500);
  expect(await looks()).toBe(0);

  await p.start();
  const by = (who: string) => expect(panel.locator("[data-by]")).toHaveAttribute("data-by", who, { timeout: 20_000 });
  const score = p.tv.getByTestId("score-0");
  await by("computer");
  await expect(p.status).toHaveText("Counting darts");
  await expect.poll(looks).toBeGreaterThan(5);
  await putDart(p.camera, true);
  await expect(score).toHaveText("451");
  await noProblems(p.camera, "the computer looks");
  await shot(p.camera, "computer-looks");
  await shot(pc, "computer");

  // Its browser stops at once, with a dart in the board.
  const kept = await pc.evaluate(() => sessionStorage.getItem("knurl.countKey"));
  await pc.goto("chrome://crash").catch(() => undefined);
  await by("phone");
  await expect(panel).toContainText(/gave no answer|Connecting to|kept dropping/);
  await p.camera.waitForTimeout(2000);
  // That dart isn't new to the phone.
  await expect(score).toHaveText("451");
  await shot(p.camera, "phone-looks");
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

  await panel.getByRole("button", { name: "Only on this phone" }).click();
  await expect(here()).toContainText("No phone yet");
  await expect(panel).toHaveText(
    `This phone looks by itself. To choose computer ${number} after all, load this page again.`,
  );
  const last = await looks();
  await p.camera.waitForTimeout(1500);
  expect(await looks()).toBe(last);
  await expect(p.status).toHaveText("Counting darts");

  await here().getByRole("button", { name: "Stop" }).click();
  await expect(here()).toHaveText("Stopped. To start again, load this page again.");
  await expect(panel).toContainText("No computer with that number");
  await shot(pc, "stopped");
  await ctx.close();
  await pcs.close();
});
