import { suggestCheckout } from "@knurl/rules";
import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;

async function start(remote: Page, game: "301" | "Around the clock", first = "Ann") {
  if (game === "Around the clock") {
    await remote.getByRole("radio", { name: "Practice" }).click();
    await remote.getByRole("radio", { name: game }).click();
  } else await remote.getByRole("radio", { name: game }).click();
  await remote.getByLabel("Player 1 name").fill(first);
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText(first.slice(0, 3));
}

/** Measured as the page opens: scrolled to the top, as nobody scrolls a remote mid-game. */
async function expectFits(remote: Page, width: number, height: number, state: string) {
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
  const b = (await remote.locator("svg.k-board").boundingBox())!;
  expect(Math.min(b.width, b.height), `${state}: board size`).toBeGreaterThanOrEqual(219.5);
  expect(b.y + b.height, `${state}: board bottom`).toBeLessThanOrEqual(height);
  if (shotsDir) await remote.screenshot({ path: `${shotsDir}/darts-fit-${width}x${height}-${state}.png` });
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
    const onScreen = (state: string) => expectFits(remote, width, height, `${game.split(" ")[0]}-${state}`);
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

test("a three-dart checkout and a long name keep the remote on a 320×568 screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  // 24 characters, the longest name allowed.
  await start(remote, "301", "Maximiliana Oosterhuizen");
  // 180, so 121 is left: a three-dart route.
  await remote.getByText("Type a dart").click();
  for (const d of ["T20", "T20", "T20"]) {
    await remote.getByLabel("Type a dart").fill(d);
    await remote.getByRole("button", { name: "Enter" }).click();
  }
  await remote.getByText("Type a dart").click();
  await remote.getByRole("button", { name: "Next player" }).click();
  for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.getByRole("img", { name: /121 left/ })).toBeVisible();
  const route = remote.locator(".remote-checkout b");
  await expect(route).toHaveText(/^\S+ \S+ \S+$/);
  // The name is cut short with a visible "…": the text is wider than the box that clips it.
  const name = remote.locator(".remote-name__text");
  expect(await name.evaluate((el) => [el.scrollWidth > el.clientWidth, getComputedStyle(el).textOverflow])).toEqual([
    true,
    "ellipsis",
  ]);
  // The route stays on one line.
  const lines = await route.evaluate((el) =>
    Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
  );
  expect(lines).toBe(1);
  await expectFits(remote, 320, 568, "checkout-121");
  await ctx.close();
});

test("darts waiting to be sent keep the visit's slots inside a 320 px screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await start(remote, "301");
  // Offline, each tapped dart's slot says "Waiting" until it is sent: the longest note a slot shows.
  await ctx.setOffline(true);
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
  const slots = remote.getByRole("group", { name: "This visit" }).getByRole("button");
  await expect(slots.nth(2)).toContainText("Waiting");
  const spill = () =>
    remote.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      slots: [...document.querySelectorAll(".k-slot")].filter((s) => s.scrollWidth > s.clientWidth + 0.5).length,
    }));
  expect(await spill()).toEqual({ page: 320, slots: 0 });
  // Still one screen offline: the hint says what is waiting, in place of the banner.
  await expect(remote.getByTestId("remote-hint")).toHaveText("Kept, and sent once you're back online");
  await expect(remote.getByTestId("phone-bar")).toContainText("Offline · 3 waiting");
  // One line: the hint leaves the board room.
  expect(await remote.getByTestId("remote-hint").evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(24);
  await expectFits(remote, 320, 568, "waiting");
  // Sent once the connection is back: the slots show points again, and still fit.
  await ctx.setOffline(false);
  await expectOpen(remote, 20_000);
  await expect(slots.nth(2)).not.toContainText("Waiting");
  expect(await spill()).toEqual({ page: 320, slots: 0 });
  await expectFits(remote, 320, 568, "waiting-sent");
  await ctx.close();
});

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const) {
  test(`offline at ${width}×${height}, the bar says so and the board stays put between taps`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const remote = await ctx.newPage();
    const code = await apiRoom(remote);
    await remote.goto(`/r/${code}/remote`);
    await expectOpen(remote);
    await start(remote, "301");
    const top = () => remote.locator("svg.k-board").evaluate((b) => Math.round(b.getBoundingClientRect().top));
    const tops = [await top()];
    await ctx.setOffline(true);
    await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
    // The bar turns into the offline notice, with the count; the hint is styled as a problem.
    const bar = remote.getByTestId("phone-bar");
    await expect(bar).toHaveClass(/is-offline/);
    await expect(bar).toContainText("Offline · nothing waiting");
    await expect(remote.getByTestId("remote-hint")).toHaveClass(/is-problem/);
    // Going offline is announced once, by an alert that takes no space.
    await expect(remote.getByRole("alert")).toContainText("Connection lost");
    tops.push(await top());
    const miss = remote.getByRole("button", { name: "Miss", exact: true });
    await miss.click();
    tops.push(await top());
    await miss.click();
    await expect(bar).toContainText("Offline · 2 waiting");
    tops.push(await top());
    // Undo's notice takes the hint's place; the bar still says what is waiting.
    await remote.getByRole("button", { name: "Undo" }).click();
    await expect(bar).toContainText("Offline · 1 waiting");
    tops.push(await top());
    expect(new Set(tops).size, `board top online, offline, after 1 and 2 darts, after Undo: ${tops.join(", ")}`).toBe(
      1,
    );
    await expectFits(remote, width, height, `offline-undo-${width}`);
    await ctx.setOffline(false);
    await expectOpen(remote, 20_000);
    await expect(bar).not.toHaveClass(/is-offline/);
    await expect(bar).toContainText(`Room ${code}`);
    expect(await top()).toBe(tops[0]);
    await ctx.close();
  });
}

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const) {
  test(`Checkouts at ${width}×${height}: one-line name, route and progress, and the board stays put across finishes`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const remote = await ctx.newPage();
    const code = await apiRoom(remote);
    await remote.goto(`/r/${code}/remote`);
    await expectOpen(remote);
    await remote.getByRole("radio", { name: "Practice" }).click();
    await remote.getByRole("radio", { name: "Checkouts" }).click();
    await remote.getByRole("radio", { name: "101–170" }).click();
    await remote.getByLabel("Player 1 name").fill("Maximiliaan van der Berg");
    await remote.getByRole("button", { name: "Remove player 2" }).click();
    await remote.getByRole("button", { name: "Start game" }).click();
    const finish = remote.getByRole("img", { name: /to finish/ });
    await expect(finish).toBeVisible();
    const top = () => remote.locator("svg.k-board").evaluate((b) => Math.round(b.getBoundingClientRect().top));
    const oneLine = (selector: string) =>
      remote.locator(selector).evaluate((el) => {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
        return el.getBoundingClientRect().height < lh * 1.6;
      });
    const tops: number[] = [];
    const check = async (state: string) => {
      tops.push(await top());
      expect(await oneLine(".remote-progress"), `${state}: progress on one line`).toBe(true);
      expect(await oneLine(".remote-checkout b"), `${state}: route on one line`).toBe(true);
      expect(await oneLine(".remote-name__text"), `${state}: name on one line`).toBe(true);
      await expectFits(remote, width, height, `checkouts-${width}-${state}`);
    };
    // A three-dart finish (101 to 170), its route shown and taken out.
    await check("finish-1");
    const left = Number(await finish.innerText());
    const route = suggestCheckout(left, 3, "double")!;
    await expect(remote.getByTestId("aim")).toHaveText(route.join(" "));
    await remote.getByText("Type a dart").click();
    for (const d of route) {
      await remote.getByLabel("Type a dart").fill(d);
      await remote.getByRole("button", { name: "Enter" }).click();
    }
    await remote.getByText("Type a dart").click();
    await expect(remote.getByTestId("remote-hint")).toHaveText("Checked out. Darts out, then Next player");
    await check("checked-out");
    await remote.getByRole("button", { name: "Next player" }).click();
    await expect(remote.getByTestId("remote-progress")).toContainText(width > 360 ? "Finish 2 of 10" : "2 of 10");
    await check("finish-2");
    for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
    await check("missed");
    expect(new Set(tops).size, `board top across finishes: ${tops.join(", ")}`).toBe(1);
    await ctx.close();
  });
}
