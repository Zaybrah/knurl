import { parseSegment, segmentCenter } from "@knurl/rules";
import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
};

/** Taps a segment's centre on the remote's board, so the dart has a board position for heatmaps. */
async function tap(page: Page, segment: string) {
  const board = page.locator("svg.k-board");
  await board.scrollIntoViewIfNeeded();
  const { x, y } = segmentCenter(parseSegment(segment));
  const point = await board.evaluate(
    (svg, [bx, by]) => {
      const m = (svg as unknown as SVGGraphicsElement).getScreenCTM()!;
      return { x: m.a * bx! + m.c * by! + m.e, y: m.b * bx! + m.d * by! + m.f };
    },
    [x, y],
  );
  await page.mouse.click(point.x, point.y);
}

test("past games list a room's games, and a game shows each player's stats and heatmap", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);

  // Before any game: the history says so.
  await remote.goto(`/r/${code}`);
  await remote.getByRole("link", { name: /Past games/ }).click();
  await expect(remote).toHaveURL(new RegExp(`/r/${code}/games$`));
  await expect(remote.getByTestId("history-empty")).toBeVisible();

  // Ann and Bob play 301: Ann 180, Bob 60, Ann checks out 121 (T20 T11 D14). Every dart on the board.
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await remote.getByRole("button", { name: "Next player" }).click();
  for (const s of ["S20", "S20", "S20"]) await tap(remote, s);
  await remote.getByRole("button", { name: "Next player" }).click();
  for (const s of ["T20", "T11", "D14"]) await tap(remote, s);
  await expect(remote.getByTestId("winner")).toHaveText("Ann wins");

  // The next setup form offers the room's players: Ann fills the "Player 2" place.
  await remote.getByRole("button", { name: "Remove player 1" }).click();
  await remote.getByRole("button", { name: "Add player" }).click();
  await expect(remote.getByLabel("Player 2 name")).toHaveValue("Player 2");
  const recent = remote.getByRole("group", { name: "Recent players" });
  await expect(recent.getByRole("button")).toHaveText(["Ann"]);
  await shot(remote, "history-chips");
  await recent.getByRole("button", { name: "Ann" }).click();
  await expect(remote.getByLabel("Player 2 name")).toHaveValue("Ann");
  await expect(recent).toHaveCount(0);

  // The history lists the game; it opens with each player's stats and heatmap.
  await remote.getByRole("link", { name: "Past games in this room" }).click();
  const row = remote.getByTestId("history-game");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Ann vs Bob");
  await expect(row).toContainText("301 · Double out · Ann won");
  await shot(remote, "history-list");
  await row.click();
  await expect(remote.getByRole("heading", { level: 1 })).toHaveText("Ann vs Bob");
  await expect(remote.getByTestId("game-meta")).toContainText("Ann won");
  const ann = remote.getByTestId("game-player-0");
  await expect(ann.getByRole("heading")).toContainText("Ann · winner");
  // 301 in six darts.
  await expect(ann).toContainText("150.5");
  await expect(ann.getByRole("img", { name: "Heatmap of 6 darts by Ann" })).toBeVisible();
  await expect(
    remote.getByTestId("game-player-1").getByRole("img", { name: "Heatmap of 3 darts by Bob" }),
  ).toBeVisible();
  await shot(remote, "history-game");
  // The whole player heading is the link: a full-size target.
  const annLink = ann.getByRole("link", { name: /^Ann/ });
  expect((await annLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await annLink.click();
  await expect(remote.getByRole("heading", { level: 1 })).toHaveText("Ann");

  // A game id from nowhere, or from another room, is not found here.
  await remote.goto(`/r/${code}/games/g_000000000000`);
  await expect(remote.getByRole("heading", { name: "Game not found" })).toBeVisible();
  // A malformed id (not valid percent-encoding) is not found either, instead of breaking the page.
  await remote.goto(`/r/${code}/games/%E0`);
  await expect(remote.getByRole("heading", { name: "Game not found" })).toBeVisible();
  await remote.getByRole("link", { name: `Past games in room ${code}` }).click();
  await expect(remote.getByRole("heading", { name: "Past games" })).toBeVisible();
  await ctx.close();
});
