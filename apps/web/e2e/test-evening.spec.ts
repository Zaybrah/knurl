/** A test evening: people score by hand, and the camera only watches. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { putDart } from "./drawn-dart";
import { trainingPhone } from "./training-phone";
import { TRAINING_CODE, TRAINING_URL, trainingServer } from "./training-server";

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

/** Answers the page's question, and gives what it asked. */
const answer = (page: Page, yes: boolean) =>
  new Promise<string>((resolve) =>
    page.once("dialog", (d) => {
      resolve(d.message());
      void (yes ? d.accept() : d.dismiss());
    }),
  );
/** Gives the TV a voice and turns its caller on: the bar must have room for that too. */
const withCaller = (context: BrowserContext) =>
  context.addInitScript(() => {
    const voice = { name: "Test", lang: "en-GB", localService: true, default: false, voiceURI: "Test" };
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        ...{ speaking: false, pending: false, speak: () => {}, cancel: () => {}, getVoices: () => [voice] },
        ...{ addEventListener: () => {}, removeEventListener: () => {} },
      },
    });
    localStorage.setItem("knurl.caller", JSON.stringify({ enabled: true, finishes: true }));
  });
const QUESTION =
  "Start a test evening for everyone in this room? No camera scores then: people enter every dart on a remote.";

/** All that a remote can say above the board. */
const HINTS = [
  "The camera saves pictures: tap every dart",
  "The cameras save pictures: tap every dart",
  "The camera only watches: tap every dart",
  "The cameras only watch: tap every dart",
  "No camera scores: tap every dart",
];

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
  await withCaller(other);
  const [remote, tv, second] = [await open("remote"), await open("scoreboard"), await open("camera")];
  await tv.setViewportSize({ width: 1280, height: 720 });
  const banner = remote.getByText(
    "Test evening: the camera saves pictures, and its darts don't count. Enter every dart here.",
  );
  await expect(remote.getByRole("button", { name: "Start game" })).toBeVisible();
  await expect(banner).toHaveCount(0);

  let question = answer(p.camera, false);
  await p.camera.getByText("Test evening:", { exact: true }).click();
  expect(await question).toBe(QUESTION);
  await expect(row).not.toBeChecked();
  question = answer(p.camera, true);
  await p.camera.getByText("Test evening:", { exact: true }).click();
  await question;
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
  // Someone could tap on the other one, so it isn't a camera that watches.
  await expect(tv.getByTestId("device-pictures")).toHaveText("Camera only saves pictures");
  await expect(tv.getByText("In this room · Test evening: enter every dart on a remote")).toBeVisible();
  await noProblems(tv, "lobby");
  await expect(banner).toBeVisible();
  await noProblems(remote, "remote without a game");
  await shot(remote, "remote-waiting-320");
  await second.close();
  await shot(tv, "tv-lobby-1280");
  // The first page that opens after it knows it too.
  await remote.reload();
  await expect(banner).toBeVisible();

  await p.remote({ type: "game.start", config });
  // One that only just started is a game too.
  await expect(row).toBeDisabled();
  await expect(remote.getByTestId("phone-bar")).toContainText(`Room ${p.room} · Test evening`);
  await expect(remote.getByTestId("remote-hint")).toHaveText("The camera saves pictures: tap every dart");
  await expect(remote.getByRole("radio", { name: "Total" })).toHaveCount(0);
  await expect(remote.getByText("Total", { exact: true })).toHaveCount(0);
  await expect(tv.getByTestId("device-camera")).toHaveText("Camera only saves pictures");
  const who = tv.getByTestId("device-remote");
  await expect(who).toHaveText("Score on a remote");
  await expect(tv.getByRole("button", { name: "Caller on" })).toBeVisible();
  // The model sees a dart. It isn't counted, and not shown either.
  await expect(p.camera.getByTestId("camera-lines")).toBeVisible();
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(2000);
  await putDart(p.camera, true);
  await p.camera.waitForTimeout(3000);
  expect(await p.darts()).toBe(0);
  await expect(p.camera.locator(".camera-lines__dart")).toHaveCount(0);
  // Back in the same place within a few seconds it is still the one from before this game, so there is no picture of it.
  p.sent.length = 0;

  // Again from the start of the page, with a dart in the board: here it doesn't have to come out first.
  await p.camera.reload();
  await expect(status).toHaveText("Watching, not scoring", { timeout: 30_000 });
  await p.camera.getByText("Camera settings", { exact: true }).click();
  await expect.poll(async () => (await p.stored()).at(-1), { timeout: 15_000 }).toEqual(["dart", 0, false]);
  expect(p.sent.map(({ info }) => info.why)).toEqual(["dart"]);
  expect(await p.darts()).toBe(0);

  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect.poll(p.darts).toBe(1);
  await expect(row).toBeDisabled();
  await expect.poll(async () => (await p.stored()).map(([why]) => why), { timeout: 15_000 }).toContain("person");
  for (const page of [remote, tv, p.camera]) expect(await fits(page)).toBe(true);
  // The hint stays on one line, whatever the cameras do.
  const lines = await remote.getByTestId("remote-hint").evaluate((e, hints) => {
    const copy = e.cloneNode() as HTMLElement;
    e.after(copy);
    const height = (text: string) => {
      copy.textContent = text;
      return copy.getBoundingClientRect().height;
    };
    const one = height("One");
    const all = [...hints, "One ".repeat(40)].map((h) => height(h) / one);
    copy.remove();
    return all;
  }, HINTS);
  expect(lines).toEqual([1, 1, 1, 1, 1, 2]);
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
  // Nothing about tapping here, also when the camera can't see the board: people score on a remote.
  const line = p.camera.getByTestId("counting-line");
  await expect(line).toBeEmpty();
  await p.away(true);
  await expect(status).toHaveText("Board not in view", { timeout: 10_000 });
  await expect(line).toBeEmpty();
  await shot(p.camera, "camera-lost-390");
  await p.away(false);
  await expect(status).toHaveText("Watching, not scoring");

  // The evening before it, and this one, which stays for testing only.
  const owner = await other.newPage();
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`${TRAINING_URL}/training`);
  await owner.getByLabel("Private code").fill(TRAINING_CODE);
  await owner.getByRole("button", { name: "Continue" }).click();
  const boxes = owner.getByLabel("Test only: never train on these");
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).toBeChecked();
  await expect(boxes.first()).toBeDisabled();
  await expect(boxes.last()).toBeEnabled();
  await expect(owner.getByText("Scored by hand on a test evening")).toHaveCount(1);
  await noProblems(owner, "/training");
  await owner.getByText("Scored by hand on a test evening").scrollIntoViewIfNeeded();
  await shot(owner, "training-page-390");
  await owner.close();

  // Turned off after the game: everything is as it was, and the camera scores again.
  await p.remote({ type: "game.abandon" });
  await p.camera.getByText("Test evening:", { exact: true }).click();
  await expect(row).not.toBeChecked();
  await expect(status).toHaveText("Board found");
  await expect(bar).toContainText(`Room ${p.room} · Camera`);
  await expect(banner).toHaveCount(0);
  // Otherwise people would go on entering darts.
  const ended = remote.getByText("The test evening has ended. The camera scores again.");
  await expect(ended).toBeVisible();
  await expect(tv.getByText("Test evening")).toHaveCount(0);
  await noProblems(remote, "remote after it");
  await shot(remote, "remote-ended-320");
  // Darts from before a game are never sent, so the game comes first.
  await p.remote({ type: "game.start", config });
  await putDart(p.camera, false);
  await p.go(true);
  await putDart(p.camera, true);
  await expect(tv.getByTestId("device-camera")).toHaveText("Camera saves pictures");
  await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
  await expect(tv.getByTestId("device-remote")).toHaveText("Remote");
  await expect(ended).toHaveCount(0);
  // And the remote enters totals again.
  await expect(remote.getByText("Total", { exact: true })).toBeVisible();
  await expect(remote.getByTestId("remote-hint")).toContainText("finish it on the board");
  await other.close();
  await p.ctx.close();
});

test("a remote also says that it's over when that comes just as a game starts", async ({ browser }) => {
  const p = await trainingPhone(browser, { playing: false });
  await p.go();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  p.camera.on("dialog", (d) => void d.accept());
  const row = p.camera.getByRole("switch", { name: "Test evening" });
  await row.click();
  await expect(row).toBeChecked();
  const other = await browser.newContext({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 2 });
  const remote = await other.newPage();
  // It takes two hours to end by itself, so here the news of that is made up.
  let over = false;
  await remote.routeWebSocket(/\/ws$/, (page) => {
    const server = page.connectToServer();
    server.onMessage((m) => page.send(over ? String(m).replace(',"testEvening":true', "") : m));
  });
  await remote.goto(`${TRAINING_URL}/r/${p.room}/remote`);
  await expect(remote.getByText("Enter every dart here.", { exact: false })).toBeVisible();
  await p.remote({ type: "game.start", config });
  await expect(remote.getByTestId("remote-hint")).toHaveText("The camera saves pictures: tap every dart");
  over = true;
  // Anyone who joins or leaves gives everyone a new list.
  await p.remote({ type: "ping" });
  await expect(remote.getByText("The test evening has ended. The camera scores again.")).toBeVisible();
  expect(await fits(remote)).toBe(true);
  await noProblems(remote, "remote");
  await shot(remote, "remote-ended-game-320");
  await other.close();
  await p.ctx.close();
});

test("doesn't say that a camera isn't counting: none does then", async ({ browser }) => {
  const p = await trainingPhone(browser, { playing: false });
  await p.go();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  p.camera.on("dialog", (d) => void d.accept());
  const row = p.camera.getByRole("switch", { name: "Test evening" });
  await row.click();
  await expect(row).toBeChecked();
  const other = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // As if the camera never gets going, and asks about it.
  await other.routeWebSocket(/\/ws$/, (page) => {
    const server = page.connectToServer();
    server.onMessage((m) =>
      page.send(String(m).replaceAll('"status":"watching"', '"status":"starting","asksEmpty":true')),
    );
  });
  const [tv, remote] = [await other.newPage(), await other.newPage()];
  await tv.goto(`${TRAINING_URL}/r/${p.room}/scoreboard`);
  await remote.goto(`${TRAINING_URL}/r/${p.room}/remote`);
  await p.remote({ type: "game.start", config });
  const state = tv.locator(".tv-state");
  await expect(state).toHaveText("Dart 1 of 3");
  await tv.waitForTimeout(8000);
  const hint = remote.getByTestId("remote-hint");
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(hint).toHaveText("The camera saves pictures: tap every dart");
  await expect(tv.getByTestId("device-camera")).toHaveText("Camera only saves pictures");
  await expect(tv.getByText(/not counting|Check the camera phone/)).toHaveCount(0);
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(state).toHaveText("Dart 2 of 3");
  await expect(hint).toHaveText("The camera saves pictures: tap every dart");
  await other.close();
  await p.ctx.close();
});

test("ends when the switch for pictures goes off, and says when it couldn't be changed", async ({ browser }) => {
  const p = await trainingPhone(browser, { playing: false });
  const row = p.camera.getByRole("switch", { name: "Test evening" });
  await p.go();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  p.camera.on("dialog", (d) => void d.accept());
  await p.camera.route("**/api/training/test-evening", (route) => route.abort());
  await row.click();
  await expect(
    p.camera.getByText("That didn't work. Check the connection, and try again between games."),
  ).toBeVisible();
  await expect(row).not.toBeChecked();
  await p.camera.unroute("**/api/training/test-evening");
  await row.click();
  await expect(row).toBeChecked();
  // The longest labels, on a small TV, with two cameras and the caller on: nothing goes past the edge or is cut short.
  const other = await browser.newContext({ viewport: { width: 1024, height: 576 } });
  await withCaller(other);
  const [tv, second] = [await other.newPage(), await other.newPage()];
  // One that watches, and one on which people can tap.
  await second.goto(`${TRAINING_URL}/r/${p.room}/camera`);
  await second.evaluate(async (room) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera" }));
    ws.send(JSON.stringify({ type: "camera.status", status: "watching", view: "second" }));
  }, p.room);
  await tv.goto(`${TRAINING_URL}/r/${p.room}/scoreboard`);
  const list = tv.getByRole("list", { name: "In this room" });
  await expect(list.getByRole("listitem").filter({ hasText: "Only watches" })).toHaveCount(1);
  await expect(list.getByRole("listitem").filter({ hasText: "Saves pictures of the board." })).toHaveCount(1);
  await expect(list.getByRole("listitem").filter({ hasText: "Doesn't count darts by itself" })).toHaveCount(1);
  expect(await fits(tv)).toBe(true);
  await tv.setViewportSize({ width: 1280, height: 720 });
  await noProblems(tv, "lobby");
  await shot(tv, "tv-lobby-only-watches-1280");
  await tv.setViewportSize({ width: 1024, height: 576 });
  await p.remote({ type: "game.start", config });
  await expect(tv.getByTestId("device-remote")).toHaveText("No remote to score on");
  await expect(tv.getByTestId("device-camera")).toHaveText("2 cameras only save pictures");
  for (const role of ["remote", "camera"])
    expect(await tv.getByTestId(`device-${role}`).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const { x, width } = (await tv.getByRole("button", { name: "Caller on" }).boundingBox())!;
  expect(x + width).toBeLessThanOrEqual(1024);
  await noProblems(tv, "TV");
  await shot(tv, "tv-no-remote-1024");
  await p.remote({ type: "game.abandon" });
  await other.close();

  await p.camera.getByRole("switch", { name: "Save training pictures" }).click();
  await expect(p.camera.getByTestId("detector-status")).toHaveText("Board found");
  await expect(row).toHaveCount(0);
  await p.ctx.close();
});
