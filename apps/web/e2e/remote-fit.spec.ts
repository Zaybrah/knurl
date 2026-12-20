import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;

async function start(remote: Page, game: "301" | "Around the clock") {
  if (game === "Around the clock") {
    await remote.getByRole("radio", { name: "Practice" }).click();
    await remote.getByRole("radio", { name: game }).click();
  } else await remote.getByRole("radio", { name: game }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
}

for (const [width, height, game] of [
  [412, 900, "301"],
  [390, 844, "301"],
  [360, 640, "301"],
  [320, 568, "301"],
  [320, 568, "Around the clock"],
] as const) {
  test(`the dart-by-dart remote fits a ${width}×${height} screen without scrolling (${game})`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const remote = await ctx.newPage();
    const code = await apiRoom(remote);
    await remote.goto(`/r/${code}/remote`);
    await expectOpen(remote);
    await start(remote, game);
    const board = remote.locator("svg.k-board");
    const onScreen = async (state: string) => {
      // Measured as the page opens: scrolled to the top, as nobody scrolls a remote mid-game.
      await remote.evaluate(() => window.scrollTo(0, 0));
      const page = await remote.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }));
      expect(page.width, `${state}: page width`).toBeLessThanOrEqual(width);
      expect(page.height, `${state}: page height`).toBeLessThanOrEqual(height);
      for (const name of ["Undo", "Miss", "Next player"]) {
        const box = (await remote.getByRole("button", { name, exact: true }).boundingBox())!;
        expect(box.y + box.height, `${state}: ${name} bottom`).toBeLessThanOrEqual(height);
        expect(box.height, `${state}: ${name} height`).toBeGreaterThanOrEqual(44);
      }
      // The board takes the height that is left, never less than its 220 px minimum.
      const b = (await board.boundingBox())!;
      expect(Math.min(b.width, b.height), `${state}: board size`).toBeGreaterThanOrEqual(219.5);
      expect(b.y + b.height, `${state}: board bottom`).toBeLessThanOrEqual(height);
      if (shotsDir)
        await remote.screenshot({
          path: `${shotsDir}/darts-fit-${width}x${height}-${game.split(" ")[0]}-${state}.png`,
        });
    };
    await onScreen("first-visit");
    // A closed visit (the hint asks for Next), then Bob's turn with Ann's visit shown as the last one.
    for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
    await onScreen("visit-done");
    await remote.getByRole("button", { name: "Next player" }).click();
    await expect(remote.getByTestId("remote-player")).toContainText("Bob");
    await onScreen("last-visit");
    await ctx.close();
  });
}
