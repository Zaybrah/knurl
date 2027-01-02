import { expect, test } from "@playwright/test";
import { phone } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { late, withChip } from "./late-chip";

test("a game goes round a browser that hears late that the graphics chip is done", async ({ playwright }) => {
  test.setTimeout(90_000);
  const browser = await withChip(playwright.chromium);
  const p = await phone(browser, { chose: "model", dart: false, before: async (ctx) => void (await late(ctx)) });
  await p.start();
  await expect(p.camera.getByText("Counting darts")).toBeVisible({ timeout: 30_000 });
  const orders = () => p.camera.evaluate(() => (window as unknown as { orders: number }).orders);
  // More than the few with which it measures at the start.
  const before = await orders();
  await expect.poll(orders).toBeGreaterThan(before + 20);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await browser.close();
});
