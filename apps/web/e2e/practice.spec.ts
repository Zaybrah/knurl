import { parseSegment, segmentCenter } from "@knurl/rules";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
};

/** Taps a segment's centre on the remote's board, or Miss. */
async function tap(page: Page, segment: string) {
  if (segment === "MISS") return page.getByRole("button", { name: "Miss", exact: true }).click();
  const board = page.locator("svg.k-board");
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

async function room(browser: Browser) {
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phoneCtx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  return { tv, remote, close: () => Promise.all([tvCtx.close(), phoneCtx.close()]) };
}

async function start(remote: Page, drill: "Around the clock" | "Bob's 27", players: string[]) {
  await remote.getByRole("radio", { name: "Practice" }).click();
  await remote.getByRole("radio", { name: drill }).click();
  await remote.getByLabel("Player 1 name").fill(players[0]!);
  if (players[1]) await remote.getByLabel("Player 2 name").fill(players[1]);
  else await remote.getByRole("button", { name: "Remove player 2" }).click();
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText(players[0]!);
}

const next = (remote: Page) => remote.getByRole("button", { name: "Next player" }).click();

test("Around the Clock: each hit moves the target on, the TV shows what to aim at, and the bull ends it", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Around the clock", ["Ann"]);
  await expect(tv.getByTestId("aim")).toHaveText("1");
  // A miss doesn't move it; a hit on any segment of the number does.
  for (const s of ["S1", "MISS", "T2"]) await tap(remote, s);
  await expect(tv.getByTestId("score-0")).toHaveText("2");
  await expect(remote.getByTestId("remote-player")).toContainText("of 21");
  await next(remote);
  await expect(remote.getByTestId("aim")).toHaveText("3");
  await expect(tv.getByTestId("aim")).toHaveText("3");
  await shot(tv, "clock-tv");
  await shot(remote, "clock-remote");
  // 3 to 20, then the bull: 19 more hits.
  const rest = [...Array.from({ length: 18 }, (_, i) => `S${i + 3}`), "SB"];
  for (let i = 0; i < rest.length; i++) {
    await tap(remote, rest[i]!);
    if (i % 3 === 2 && i < rest.length - 1) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann went round in 22 darts");
  await expect(remote.getByText(/Ann 20 of 22 darts hit/)).not.toBeVisible();
  await expect(remote.getByText(/Ann 21 of 22 darts hit/)).toBeVisible();
  await expect(tv.getByTestId("winner")).toHaveText("Ann went round in 22 darts");
  await expect(tv.getByTestId("hits-0")).toHaveText("21");
  await shot(tv, "clock-tv-end");
  await close();
});

test("Bob's 27: hits add the double, a round without one takes it off, and a player who is out is skipped", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Bob's 27", ["Ann", "Bob"]);
  await expect(remote.getByRole("button", { name: "Fewer legs" })).toHaveCount(0);
  await expect(tv.getByTestId("aim")).toHaveText("D1");
  // Ann misses D1 to D5 (27 - 2 - 4 - 6 - 8 - 10 = -3: out); Bob hits each once.
  for (let r = 1; r <= 5; r++) {
    for (let d = 0; d < 3; d++) await tap(remote, "MISS");
    await next(remote);
    await tap(remote, `D${r}`);
    await tap(remote, "MISS");
    await tap(remote, "MISS");
    if (r === 1) {
      await expect(tv.getByTestId("score-0")).toHaveText("25");
      await expect(tv.getByTestId("score-1")).toHaveText("29");
    }
    await next(remote);
  }
  // Ann's turn: she's out, so there's nothing to throw.
  await expect(remote.getByTestId("remote-hint")).toHaveText("Ann is out of the game. Next player");
  await expect(tv.getByTestId("current-player")).toHaveText("Ann");
  await expect(tv.getByText("Out: Next player")).toBeVisible();
  await shot(remote, "bobs-out");
  await next(remote);
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(remote.getByTestId("aim")).toHaveText("D6");
  // 27 + 2 + 4 + 6 + 8 + 10
  await expect(tv.getByTestId("score-1")).toHaveText("57");
  await shot(tv, "bobs-tv");
  await close();
});

test("Bob's 27 alone ends when the player is out, with the score", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Bob's 27", ["Ann"]);
  for (let r = 1; r <= 5; r++) {
    for (let d = 0; d < 3; d++) await tap(remote, "MISS");
    if (r < 5) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann scored -3");
  await expect(tv.getByTestId("winner")).toHaveText("Ann scored -3");
  await close();
});

test("the setup form with Practice fits a 320 px screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "Practice" }).click();
  for (const drill of ["Around the clock", "Bob's 27"]) {
    await remote.getByRole("radio", { name: drill }).click();
    expect(await remote.evaluate(() => document.documentElement.scrollWidth), drill).toBeLessThanOrEqual(320);
  }
  await shot(remote, "practice-setup-320");
  await ctx.close();
});
