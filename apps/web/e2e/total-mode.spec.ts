import { expect, test, type Browser, type Page } from "@playwright/test";

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
};

async function roomWithTv(browser: Browser) {
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const res = await tv.request.post("/api/rooms");
  const { code } = (await res.json()) as { code: string };
  await tv.goto(`/r/${code}/scoreboard`);
  const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phoneCtx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "open");
  return { tv, remote, code, close: () => Promise.all([tvCtx.close(), phoneCtx.close()]) };
}

async function start301(remote: Page) {
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
}

const key = (remote: Page, digits: string) =>
  digits
    .split("")
    .reduce(
      (p, d) =>
        p.then(() =>
          remote.getByRole("group", { name: "Number pad" }).getByRole("button", { name: d, exact: true }).click(),
        ),
      Promise.resolve(),
    );
const quick = (remote: Page, n: number) =>
  remote
    .getByRole("group", { name: "Common scores" })
    .getByRole("button", { name: String(n), exact: true })
    .click();

test("in Total mode a remote scores whole visits, asks the darts of a checkout, and refuses impossible totals", async ({
  browser,
}) => {
  const { tv, remote, close } = await roomWithTv(browser);
  await start301(remote);
  await remote.getByRole("radio", { name: "Total" }).click();
  await expect(remote.getByRole("group", { name: "Number pad" })).toBeVisible();
  await shot(remote, "total-pad");

  // Ann 140: the next player is up at once, as after three darts and Next.
  await quick(remote, 140);
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(tv.getByTestId("score-0")).toHaveText("161");
  await expect(remote.getByRole("group", { name: /Last visit, Ann/ })).toContainText("140");

  // Remembered on this phone.
  await remote.reload();
  await expect(remote.getByRole("radio", { name: "Total" })).toHaveAttribute("aria-checked", "true");

  // Bob types 179: refused on the phone, nothing sent.
  await key(remote, "179");
  await expect(remote.getByTestId("total-value")).toHaveText("179");
  await remote.getByRole("button", { name: "Enter 179" }).click();
  await expect(remote.getByTestId("total-problem")).toHaveText("No three darts score 179");
  await shot(remote, "total-refused");
  await expect(tv.getByTestId("current-player")).toHaveText("Bob");
  for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Delete last digit" }).click();
  await key(remote, "100");
  await expect(remote.getByText("201 left")).toBeVisible();
  await remote.getByRole("button", { name: "Enter 100" }).click();
  await expect(tv.getByTestId("score-1")).toHaveText("201");
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");

  // Ann 60, then one Undo takes back the visit and its Next.
  await quick(remote, 60);
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(remote.getByText("Removed Ann's 60")).toBeVisible();
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
  await expect(tv.getByTestId("score-0")).toHaveText("161");
  await quick(remote, 60);
  await expect(tv.getByTestId("score-0")).toHaveText("101");

  // Bob can't bust from 201, so he enters 45; then Ann busts from 101.
  await remote.getByRole("button", { name: "Bust" }).click();
  await expect(remote.getByTestId("total-problem")).toHaveText("You can't bust from 201");
  await quick(remote, 45);
  await expect(tv.getByTestId("score-1")).toHaveText("156");
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
  await remote.getByRole("button", { name: "Bust" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(tv.getByTestId("score-0")).toHaveText("101");
  await expect(remote.getByRole("group", { name: /Last visit, Ann/ })).toContainText("Bust");
  await quick(remote, 26);
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");

  // Ann on 101: 100 would leave 1, so it is refused; the checkout asks how many darts.
  await quick(remote, 100);
  await expect(remote.getByTestId("total-problem")).toHaveText("100 from 101 is a bust. Enter Bust instead");
  await remote.getByRole("button", { name: "Checkout 101" }).click();
  await expect(remote.getByText("Checkout 101. How many darts?")).toBeVisible();
  await expect(remote.getByRole("button", { name: "1 dart" })).toBeDisabled();
  await shot(remote, "total-darts-question");
  await remote.getByRole("button", { name: "2 darts" }).click();
  await expect(remote.getByTestId("winner")).toHaveText("Ann wins");
  // 301 in 11 darts: three visits of three, then the checkout in two.
  await expect(remote.getByText(/Ann 82\.1 avg/)).toBeVisible();
  await expect(tv.getByText("Ann wins").first()).toBeVisible();
  await close();
});

test("a visit started dart by dart is finished on the board, also in Total mode", async ({ browser }) => {
  const { remote, close } = await roomWithTv(browser);
  await start301(remote);
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await remote.getByRole("radio", { name: "Total" }).click();
  await expect(remote.getByRole("group", { name: "Number pad" })).toHaveCount(0);
  await expect(remote.getByTestId("remote-hint")).toHaveText("This visit has darts: finish it on the board (Darts)");
  await remote.getByRole("radio", { name: "Darts" }).click();
  await expect(remote.locator("svg.k-board")).toBeVisible();
  await close();
});

test("darts still waiting when Knurl is updated are kept and sent after the reload", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  // "pass" connects to the server; "outdated" answers like a server after an update (close 4426).
  let mode: "pass" | "outdated" = "pass";
  await ctx.routeWebSocket(/\/ws$/, (ws) => {
    if (mode === "outdated") {
      ws.onMessage(() => ws.close({ code: 4426, reason: "protocol changed" }));
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => ws.send(m));
  });
  const remote = await ctx.newPage();
  const res = await remote.request.post("/api/rooms");
  const { code } = (await res.json()) as { code: string };
  await remote.goto(`/r/${code}/remote`);
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "open");
  await start301(remote);

  await ctx.setOffline(true);
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await remote.getByRole("button", { name: "Next player" }).click();
  mode = "outdated";
  await ctx.setOffline(false);
  await expect(remote.getByTestId("room-unavailable")).toHaveAttribute("data-reason", "outdated");
  await expect(remote.getByTestId("kept-queue")).toHaveText(
    "Not sent yet: 2 darts and Next player. They are kept, and sent after the reload.",
  );
  await shot(remote, "kept-queue");

  mode = "pass";
  await remote.reload();
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "open");
  // Applied by the server: Bob is up, with nothing left waiting.
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(remote.getByTestId("remote-hint")).toHaveText("Tap where the dart landed");
  expect(await remote.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("knurl.queue.")))).toEqual(
    [],
  );
  // A fresh page in the same tab finds nothing to resend.
  await remote.reload();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await ctx.close();
});

for (const [width, height, needed] of [
  [412, 900, ["Enter score", "Bust", "Undo"]],
  [390, 844, ["Enter score", "Bust", "Undo"]],
  [360, 640, ["Enter score", "Bust", "Undo"]],
  [320, 568, ["Enter score"]],
] as const) {
  test(`the Total pad fits a ${width}×${height} screen without scrolling`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const remote = await ctx.newPage();
    const res = await remote.request.post("/api/rooms");
    const { code } = (await res.json()) as { code: string };
    await remote.goto(`/r/${code}/remote`);
    await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "open");
    await start301(remote);
    await remote.getByRole("radio", { name: "Total" }).click();
    const onScreen = async (state: string) => {
      // Nothing wider than the screen, and the buttons that matter fully on it, both ways.
      expect(
        await remote.evaluate(() => document.documentElement.scrollWidth),
        `${state}: page width`,
      ).toBeLessThanOrEqual(width);
      for (const name of needed) {
        const box = (await remote.getByRole("button", { name, exact: true }).boundingBox())!;
        expect(box.y + box.height, `${state}: ${name} bottom`).toBeLessThanOrEqual(height);
        expect(box.x, `${state}: ${name} left`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${state}: ${name} right`).toBeLessThanOrEqual(width);
      }
      expect(await remote.locator("#remote-undo").count(), `${state}: one Undo id`).toBe(1);
      // No button's label or icon spills out of it.
      const spilling = await remote.locator(".total-pad .k-btn").evaluateAll((els) =>
        els
          .filter((e) => {
            const box = e.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(e);
            const inner = range.getBoundingClientRect();
            return inner.left < box.left - 0.5 || inner.right > box.right + 0.5;
          })
          .map((e) => e.textContent),
      );
      expect(spilling, `${state}: buttons whose content is wider than they are`).toEqual([]);
      // No control of the pad overlaps another.
      const boxes = await remote
        .locator(".total-pad .k-btn")
        .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i]!, boxes[j]!];
          const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${state}: pad buttons ${i} and ${j} overlap`).toBe(true);
        }
      await shot(remote, `fit-${width}x${height}-${state}`);
    };
    await onScreen("first-visit");
    // After two visits, with a last visit to show; then Ann on a finish, with the Checkout button.
    await quick(remote, 140);
    await quick(remote, 100);
    await quick(remote, 60);
    await quick(remote, 26);
    await expect(remote.getByRole("button", { name: "Checkout 101" })).toBeVisible();
    await onScreen("checkout");
    // Darts mode on the same screen is no wider than it either.
    await remote.getByRole("radio", { name: "Darts" }).click();
    await expect(remote.locator("svg.k-board")).toBeVisible();
    expect(
      await remote.evaluate(() => document.documentElement.scrollWidth),
      "darts mode: page width",
    ).toBeLessThanOrEqual(width);
    // A visit closed in Darts mode, then Total: the slots and the action row show instead of the pad.
    for (let i = 0; i < 3; i++) await remote.getByRole("button", { name: "Miss", exact: true }).click();
    await remote.getByRole("radio", { name: "Total" }).click();
    await expect(remote.getByRole("button", { name: "Next player" })).toBeVisible();
    expect(
      await remote.evaluate(() => document.documentElement.scrollWidth),
      "closed visit in Total mode: page width",
    ).toBeLessThanOrEqual(width);
    await shot(remote, `fit-${width}x${height}-closed-visit`);
    await ctx.close();
  });
}
