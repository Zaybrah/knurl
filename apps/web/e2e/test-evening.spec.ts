/** A test evening: people score by hand, and the camera only watches. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { trainingPhone } from "./training-phone";
import { asOwner, TRAINING_URL, trainingServer } from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/test-${name}.png` });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
};
/** Nothing is wider than the screen. */
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer();
});
test.afterEach(() => server.stop());

const config = { kind: "x01", players: ["Annemarie", "Bob"], startScore: 501, legs: 2 };

test("people score by hand, no camera does, and every screen says so", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await trainingPhone(browser);
  const row = p.camera.getByRole("switch", { name: "Test evening" });
  const status = p.camera.getByTestId("detector-status");
  const bar = p.camera.getByTestId("phone-bar");
  await p.go();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  // A game is going on, in which a dart was thrown.
  await expect(row).toBeDisabled();
  await expect(p.camera.getByText("You can change this between games.")).toBeVisible();
  await p.remote({ type: "game.abandon" });
  await expect(row).toBeEnabled();

  // A TV, a small phone as a remote that enters totals, and a camera phone without a key.
  const other = await browser.newContext({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 2 });
  await other.addInitScript(
    () => localStorage.getItem("knurl.remoteInput") ?? localStorage.setItem("knurl.remoteInput", "total"),
  );
  const open = async (role: string) => {
    const page = await other.newPage();
    await page.goto(`${TRAINING_URL}/r/${p.room}/${role}`);
    return page;
  };
  const [remote, tv, second] = [await open("remote"), await open("scoreboard"), await open("camera")];
  await tv.setViewportSize({ width: 1280, height: 720 });
  const banner = remote.getByText(
    "Test evening: the camera only watches and its darts don't count. Enter every dart here.",
  );
  await expect(remote.getByRole("button", { name: "Start game" })).toBeVisible();
  await expect(banner).toHaveCount(0);

  await p.camera.getByText("Test evening:", { exact: true }).click();
  await expect(row).toBeChecked();
  await expect(p.camera.getByText("Its darts don't count. Score every dart by hand on a remote.")).toBeVisible();
  await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
  await noProblems(p.camera, "the switch");
  await shot(p.camera, "switch-390");
  await expect(status).toHaveText("Watching, not scoring");
  await expect(bar).toContainText(`Room ${p.room} · Test evening`);
  await expect(second.getByTestId("phone-bar")).toContainText(`Room ${p.room} · Test evening`);
  await expect(p.camera.getByText("Score every dart on a remote.", { exact: false }).last()).toBeVisible();
  await p.camera.evaluate(() => scrollTo(0, 0));
  await shot(p.camera, "camera-waiting-390");
  await expect(tv.getByTestId("device-pictures")).toHaveText("2 cameras only save pictures");
  await expect(banner).toBeVisible();
  await noProblems(remote, "remote without a game");
  await shot(remote, "remote-waiting-320");
  await second.close();
  await expect(tv.getByTestId("device-pictures")).toHaveText("Camera only saves pictures");
  // The first page that opens after it knows it too.
  await remote.reload();
  await expect(banner).toBeVisible();

  await p.remote({ type: "game.start", config });
  await expect(row).toBeEnabled();
  await expect(remote.getByTestId("phone-bar")).toContainText(`Room ${p.room} · Test evening`);
  await expect(remote.getByTestId("remote-hint")).toHaveText("The camera only watches: tap every dart");
  await expect(remote.getByRole("radio", { name: "Total" })).toHaveCount(0);
  await expect(remote.getByText("Total", { exact: true })).toHaveCount(0);
  await expect(tv.getByTestId("device-camera")).toHaveText("Camera only saves pictures");
  // The model sees a dart all the time. It isn't counted, and not shown either.
  await expect(p.camera.getByTestId("camera-lines")).toBeVisible();
  await p.camera.waitForTimeout(3000);
  expect(await p.darts()).toBe(0);
  await expect(p.camera.locator(".camera-lines__dart")).toHaveCount(0);

  // This model never sees a dart come out, and one from the game before gives no pictures. So start afresh.
  await p.camera.reload();
  await expect(status).toHaveText("Watching, not scoring", { timeout: 30_000 });
  await p.camera.getByText("Camera settings", { exact: true }).click();
  await expect.poll(p.stored, { timeout: 15_000 }).toEqual([["dart", 0, false]]);
  expect(await p.darts()).toBe(0);

  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect.poll(p.darts).toBe(1);
  await expect(row).toBeDisabled();
  await expect.poll(async () => (await p.stored()).map(([why]) => why), { timeout: 15_000 }).toContain("person");
  for (const page of [remote, tv, p.camera]) expect(await fits(page)).toBe(true);
  // The hint stays on one line, so the board doesn't move.
  const hint = await remote
    .getByTestId("remote-hint")
    .evaluate((e) => [e.scrollWidth <= e.clientWidth, e.getClientRects().length]);
  expect(hint).toEqual([true, 1]);
  // The top line isn't cut short, also with a room code of wide letters.
  const cut = await remote.getByTestId("phone-bar").evaluate((e, room) => {
    // A copy: React loses its place when its own text is changed.
    const copy = e.cloneNode(true) as HTMLElement;
    const line = copy.firstElementChild!;
    line.textContent = line.textContent.replace(room, "WQS7QP");
    e.after(copy);
    const short = line.scrollWidth > line.clientWidth;
    copy.remove();
    return short;
  }, p.room);
  expect(cut).toBe(false);
  await noProblems(remote, "remote");
  await noProblems(p.camera, "camera");
  await shot(remote, "remote-320");
  await shot(tv, "tv-1280");
  await p.camera.evaluate(() => scrollTo(0, 0));
  await p.camera.setViewportSize({ width: 320, height: 568 });
  await expect(status).toHaveText("Watching, not scoring");
  expect(await fits(p.camera)).toBe(true);
  await shot(p.camera, "camera-320");
  await p.camera.setViewportSize({ width: 390, height: 844 });
  await shot(p.camera, "camera-390");

  // The evening before it, and this one, which is only for testing.
  const { evenings } = (await (await asOwner("GET")).json()) as { evenings: { testOnly: boolean }[] };
  expect(evenings.map((e) => e.testOnly)).toContain(true);

  // Turned off after the game: everything is as it was, and the camera scores again.
  await p.remote({ type: "game.abandon" });
  await p.camera.getByText("Test evening:", { exact: true }).click();
  await expect(row).not.toBeChecked();
  await expect(status).toHaveText("Ready");
  await expect(bar).toContainText(`Room ${p.room} · Camera`);
  await expect(banner).toHaveCount(0);
  // Darts from before a game are never sent, so the game comes first.
  await p.remote({ type: "game.start", config });
  await p.go(true);
  await expect(tv.getByTestId("device-camera")).toHaveText("Camera saves pictures");
  await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
  // And the remote enters totals again.
  await expect(remote.getByText("Total", { exact: true })).toBeVisible();
  await expect(remote.getByTestId("remote-hint")).toContainText("finish it on the board");
  await other.close();
  await p.ctx.close();
});

test("ends when the switch for pictures goes off, and says when it couldn't be changed", async ({ browser }) => {
  const p = await trainingPhone(browser, { playing: false });
  const row = p.camera.getByRole("switch", { name: "Test evening" });
  await p.go();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  await p.camera.route("**/api/training/test-evening", (route) => route.abort());
  await row.click();
  await expect(
    p.camera.getByText("That didn't work. Check the connection, and try again between games."),
  ).toBeVisible();
  await expect(row).not.toBeChecked();
  await p.camera.unroute("**/api/training/test-evening");
  await row.click();
  await expect(row).toBeChecked();
  await p.camera.getByRole("switch", { name: "Save training pictures" }).click();
  await expect(p.camera.getByTestId("detector-status")).toHaveText("Ready");
  await expect(row).toHaveCount(0);
  await p.ctx.close();
});
