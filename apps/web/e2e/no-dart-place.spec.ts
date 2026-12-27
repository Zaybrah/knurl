/** Something in the board that the camera takes for a dart, after somebody said that it isn't one. SHOTS=<folder> */
import { expect, test, type Page } from "@playwright/test";
import { phone } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen } from "./helpers";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/no-dart-${name}.png` });
};

test("doesn't count again after No dart, also when it was out of sight, until the phone is moved", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await phone(browser, { chose: "model", dart: false, confidence: 0.4 });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  const remote = await p.ctx.newPage();
  await remote.setViewportSize({ width: 390, height: 844 });
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  const score = p.tv.getByTestId("score-0");
  await putDart(p.camera, true);
  await expect(score).toHaveText("451");
  await shot(p.tv, "counted");

  await remote
    .getByRole("group", { name: /^This visit$/ })
    .getByRole("button")
    .first()
    .click();
  await remote.getByRole("group", { name: "What it was" }).getByRole("button", { name: "No dart" }).click();
  await expect(score).toHaveText("501");
  const staysOut = async (ms: number) => {
    await p.camera.waitForTimeout(ms);
    await expect(score).toHaveText("501", { timeout: 1 });
    await expect(p.tv.locator(".tv-state")).toHaveText("Dart 1 of 3", { timeout: 1 });
  };
  await staysOut(4000);
  // Longer out of sight than a dart that was pulled out has to be.
  await putDart(p.camera, false);
  await staysOut(8000);
  await putDart(p.camera, true);
  await staysOut(4000);
  await shot(p.tv, "stays-out");
  await shot(p.camera, "phone");

  // Also for the next player.
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(p.camera.getByTestId("camera-player")).toHaveText("Player 2 to throw");
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(8000);
  await putDart(p.camera, true);
  await p.camera.waitForTimeout(4000);
  await expect(p.tv.getByTestId("score-1")).toHaveText("501", { timeout: 1 });

  // From somewhere else it may look different, and what is there can be a dart.
  await putDart(p.camera, false);
  await p.farther();
  await p.camera.waitForTimeout(8000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
  await p.ctx.close();
});
