import { playerId } from "@knurl/protocol";
import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;

/** Types darts in "Type a dart" (opening it when it's folded away), then folds it away when still there. */
async function typeDarts(remote: Page, darts: string[]) {
  const input = remote.getByLabel("Type a dart");
  if (!(await input.isVisible())) await remote.getByText("Type a dart").click();
  for (const d of darts) {
    await input.fill(d);
    await remote.getByRole("button", { name: "Enter" }).click();
  }
  if (await input.isVisible()) await remote.getByText("Type a dart").click();
}
/**
 * Waits until the server lists this many finished games in the room. The remote shows a game over from its
 * own prediction as soon as the last dart is tapped; the stats only count what the server has.
 */
async function serverFinished(remote: Page, code: string, n: number) {
  await expect
    .poll(async () => {
      const res = await remote.request.get(`/api/rooms/${code}/games`);
      const { games } = (await res.json()) as { games: { status: string }[] };
      return games.filter((g) => g.status === "finished").length;
    })
    .toBe(n);
}
const next = (remote: Page) => remote.getByRole("button", { name: "Next player" }).click();
const misses = async (remote: Page, n: number) => {
  for (let i = 0; i < n; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
};

async function startBobs27(remote: Page) {
  await remote.getByRole("radio", { name: "Practice" }).click();
  await remote.getByRole("radio", { name: "Bob's 27" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  const remove = remote.getByRole("button", { name: "Remove player 2" });
  if (await remove.count()) await remove.click();
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
}

test("a player's stats show progress per game and their hit rate at each double", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);

  // X01 301: Ann reaches 40, misses D20 once, then checks out on D20.
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await typeDarts(remote, ["T20", "T20", "T20"]);
  await next(remote);
  await misses(remote, 3);
  await next(remote);
  await typeDarts(remote, ["T20", "S1", "S20"]);
  await next(remote);
  await misses(remote, 3);
  await next(remote);
  await misses(remote, 1);
  await typeDarts(remote, ["D20"]);
  await expect(remote.getByTestId("winner")).toHaveText("Ann wins");
  await serverFinished(remote, code, 1);

  // Bob's 27, twice: all misses (out on -3); then D1 once and out in round 6 (29 - 4 - 6 - 8 - 10 - 12 = -11).
  await startBobs27(remote);
  for (let r = 0; r < 5; r++) {
    await misses(remote, 3);
    if (r < 4) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann scored -3");
  await serverFinished(remote, code, 2);
  await startBobs27(remote);
  await typeDarts(remote, ["D1"]);
  await misses(remote, 2);
  for (let r = 1; r < 6; r++) {
    await next(remote);
    await misses(remote, 3);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann scored -11");
  await serverFinished(remote, code, 3);

  // Bob alone, three misses: with the first game, two X01 games at 0.0.
  await remote.getByRole("radio", { name: "Match" }).click();
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await misses(remote, 3);
  await expect(remote.getByTestId("remote-hint")).toHaveText("Visit done. Darts out, then Next player");
  // The server has his three darts before the page is left.
  await expect
    .poll(async () => {
      const res = await remote.request.get(`/api/rooms/${code}/games`);
      return ((await res.json()) as { games: { darts: number }[] }).games[0]?.darts;
    })
    .toBe(3);

  await remote.goto(`/r/${code}/stats/${playerId("Ann")}`);
  // One X01 game makes no chart; two Bob's 27 games do, per game as they were played today.
  const bobs = remote.getByTestId("progress-bobs27");
  await expect(bobs).toContainText("Bob's 27 score");
  await expect(bobs).toContainText("per game");
  await expect(remote.getByTestId("progress-bobs27-latest")).toHaveText("-11");
  await expect(bobs).toContainText("from -3");
  await expect(bobs.locator(".progress__bars li")).toHaveText(["Game 1: -3", "Game 2: -11"]);
  // Each value is written under its bar; the bars hang from the zero line, the latest (-11) the longer one.
  await expect(remote.getByTestId("progress-bobs27-values").locator("li")).toHaveText(["-3", "-11"]);
  const [g1, g2] = await remote.getByTestId("progress-bobs27-bar").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const plot = el.closest("ol")!.getBoundingClientRect();
      return { fromTop: Math.round(r.top - plot.top), height: r.height };
    }),
  );
  expect(g1!.fromTop).toBe(0);
  expect(g2!.fromTop).toBe(0);
  expect(g2!.height).toBeGreaterThan(g1!.height * 3);
  // One X01 game: no chart yet, and the page says why.
  await expect(remote.getByTestId("progress-hint")).toHaveText("A chart appears once there are two games of a kind.");
  await expect(remote.getByTestId("progress-x01")).toHaveCount(0);

  // Doubles: D20 1 of 2 (X01); D1 1 of 6 and D2 to D5 0 of 6 (Bob's 27); D6 0 of 3.
  const doubles = remote.getByTestId("doubles");
  await expect(doubles).toContainText("35 darts at a double");
  await expect(remote.getByTestId("double-D20")).toContainText("50%");
  await expect(remote.getByTestId("double-D20")).toContainText("1/2");
  await expect(remote.getByTestId("double-D1")).toContainText("17%");
  await expect(remote.getByTestId("double-D6")).toContainText("0/3");
  await expect(remote.getByTestId("double-D7")).toContainText("–");
  await expect(remote.getByTestId("doubles-extremes")).toHaveText(
    "Of the doubles with 5 or more darts: best D1, 17% (1 of 6); needs work D2, 0% (0 of 6).",
  );
  // Only doubles with 5 darts or more are shaded: D20 at 50% (2 darts) keeps the plain fill, so it can't
  // look better than the best.
  await expect(remote.getByTestId("double-D1")).toHaveClass(/is-rated/);
  await expect(remote.getByTestId("double-D1")).toHaveClass(/is-best/);
  await expect(remote.getByTestId("double-D20")).toHaveClass(/is-few/);
  await expect(remote.getByTestId("double-D20")).not.toHaveClass(/is-rated/);
  expect(await remote.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (shotsDir) await remote.screenshot({ path: `${shotsDir}/stats-insights.png`, fullPage: true });
  // And at 320 px, the grid of doubles still fits.
  await remote.setViewportSize({ width: 320, height: 568 });
  expect(await remote.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (shotsDir) await remote.screenshot({ path: `${shotsDir}/stats-insights-320.png`, fullPage: true });

  // Bob: two X01 games, all misses. 0.0 is a result: the chart shows it, each 0.0 written on the zero line.
  await remote.goto(`/r/${code}/stats/${playerId("Bob")}`);
  const x01 = remote.getByTestId("progress-x01");
  await expect(x01).toContainText("3-dart average");
  await expect(remote.getByTestId("progress-x01-values").locator("li")).toHaveText(["0.0", "0.0"]);
  const marks = await remote.getByTestId("progress-x01-bar").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const plot = el.closest("ol")!.getBoundingClientRect();
      return { height: r.height, bottomGap: Math.round(plot.bottom - r.bottom) };
    }),
  );
  expect(marks).toEqual([
    { height: 2, bottomGap: 0 },
    { height: 2, bottomGap: 0 },
  ]);
  await expect(remote.getByTestId("progress-hint")).toHaveCount(0);
  await ctx.close();
});
