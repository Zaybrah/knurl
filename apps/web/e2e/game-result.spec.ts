import { expect, test } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
] as const) {
  test(`the game-over heading on a ${width}×${height} TV: long names on a small line, the result on one`, async ({
    browser,
  }) => {
    const tvCtx = await browser.newContext({ viewport: { width, height } });
    const tv = await tvCtx.newPage();
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const phone = await phoneCtx.newPage();
    await phone.goto(`/r/${code}/remote`);
    await expectOpen(phone);
    // Bob's 27, both miss five rounds: out on -3 together, a tie of two long names.
    await phone.getByRole("radio", { name: "Practice" }).click();
    await phone.getByRole("radio", { name: "Bob's 27" }).click();
    await phone.getByLabel("Player 1 name").fill("Maximiliaan van der Berg");
    await phone.getByLabel("Player 2 name").fill("Johannes van den Broeke");
    await phone.getByRole("button", { name: "Start game" }).click();
    for (let v = 0; v < 10; v++) {
      for (let d = 0; d < 3; d++) await phone.getByRole("button", { name: "Miss", exact: true }).click();
      if (v < 9) await phone.getByRole("button", { name: "Next player" }).click();
    }
    const sentence = "Maximiliaan van der Berg and Johannes van den Broeke tie on -3";
    // One sentence for screen readers and tests, on both screens.
    await expect(tv.getByTestId("winner")).toHaveText(sentence);
    await expect(phone.getByTestId("winner")).toHaveText(sentence);
    const fit = (selector: string) =>
      tv.locator(selector).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(el).fontSize) * 1.3;
        return { cut: el.scrollWidth > el.clientWidth + 0.5, lines: Math.round(r.height / line) };
      });
    expect(await fit(".tv-won .game-result__what"), "the result").toEqual({ cut: false, lines: 1 });
    expect((await fit(".tv-won .game-result__who")).lines, "the names, one line").toBe(1);
    expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.SHOTS) await tv.screenshot({ path: `${process.env.SHOTS}/tv-result-tie-${width}.png` });
    await Promise.all([tvCtx.close(), phoneCtx.close()]);
  });
}

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const) {
  test(`the game-over heading on a ${width}×${height} remote: long names cut short, nothing past the edge`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const phone = await ctx.newPage();
    const code = await apiRoom(phone);
    await phone.goto(`/r/${code}/remote`);
    await expectOpen(phone);
    await phone.getByRole("radio", { name: "Practice" }).click();
    await phone.getByRole("radio", { name: "Bob's 27" }).click();
    await phone.getByLabel("Player 1 name").fill("Maximiliaan van der Berg");
    await phone.getByLabel("Player 2 name").fill("Alexandra Vandenbroucke");
    await phone.getByRole("button", { name: "Start game" }).click();
    for (let v = 0; v < 10; v++) {
      for (let d = 0; d < 3; d++) await phone.getByRole("button", { name: "Miss", exact: true }).click();
      if (v < 9) await phone.getByRole("button", { name: "Next player" }).click();
    }
    await expect(phone.getByTestId("winner")).toHaveText(
      "Maximiliaan van der Berg and Alexandra Vandenbroucke tie on -3",
    );
    await phone.evaluate(() => window.scrollTo(0, 0));
    expect(await phone.evaluate(() => document.documentElement.scrollWidth), "page width").toBeLessThanOrEqual(width);
    // The names are cut short on their line; the result and Rematch are fully on screen.
    expect(
      await phone.locator(".game-result__who").evaluate((el) => el.scrollWidth > el.clientWidth),
      "names cut short",
    ).toBe(true);
    for (const target of [phone.locator(".game-result__what"), phone.getByRole("button", { name: "Rematch" })]) {
      const box = (await target.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/remote-result-tie-${width}.png` });
    await ctx.close();
  });
}
