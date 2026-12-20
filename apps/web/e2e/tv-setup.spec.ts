import { expect, test } from "@playwright/test";
import { apiRoom } from "./helpers";

const shotsDir = process.env.SHOTS;

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
] as const) {
  test(`the TV's new-game form fits a ${width}×${height} screen at TV size`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const tv = await ctx.newPage();
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    await tv.getByRole("button", { name: "or set one up here" }).click();
    const start = tv.getByRole("button", { name: "Start game" });
    // Enabled once the room connection is open.
    await expect(start).toBeEnabled();
    const cancel = tv.getByRole("button", { name: "Cancel" });
    const check = async (state: string) => {
      for (const button of [start, cancel]) {
        const box = (await button.boundingBox())!;
        expect(box.y + box.height, `${state}: bottom`).toBeLessThanOrEqual(height);
      }
      // The page itself doesn't scroll, and the type is TV size (30 px labels at 1080p, scaled).
      expect(
        await tv.evaluate(() => document.documentElement.scrollHeight),
        `${state}: page height`,
      ).toBeLessThanOrEqual(height);
      const size = await start.evaluate((b) => parseFloat(getComputedStyle(b).fontSize));
      expect(size, `${state}: Start game text`).toBeGreaterThanOrEqual((30 * height) / 1080);
      if (shotsDir) await tv.screenshot({ path: `${shotsDir}/tv-setup-${width}-${state}.png` });
    };
    await check("two-players");
    for (let i = 0; i < 4; i++) await tv.getByRole("button", { name: "Add player" }).click();
    await expect(tv.getByLabel("Player 6 name")).toBeVisible();
    await check("six-players");
    await tv.getByRole("radio", { name: "Practice" }).click();
    await check("practice");
    await tv.getByRole("radio", { name: "Bob's 27" }).click();
    await check("bobs27");
    await cancel.click();
    await expect(tv.getByTestId("room-code")).toHaveText(code);
    await ctx.close();
  });
}
