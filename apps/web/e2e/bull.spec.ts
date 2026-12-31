/** People throw for the bull before a game: the list on the TV, the remote and the camera phone. SHOTS=<folder> */
import { segmentAt } from "@knurl/rules";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noProblems, phone, remoteOf, SIZES } from "./camera-phone";
import { expectOpen, handled } from "./helpers";
import { room } from "./tv-room";

const match = (...players: string[]) => ({ kind: "x01", players, startScore: 501, bull: true });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bull-${name}.png` });
};
const nameOf = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}\\b.*Was closest$`) });
const title = (page: Page) => page.getByTestId("bull-title");
/** For a moment the list does nothing: it comes where another button was. */
const rested = (page: Page) => page.waitForTimeout(800);

/** A TV and a remote, with a camera that says what the test tells it to. */
async function evening(browser: Browser, viewport = SIZES["390x844"], { withRemote = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await context.newPage();
  const r = await room(tv);
  await tv.evaluate(() => {
    const page = window as unknown as { sockets: { camera: WebSocket; hand: WebSocket }; bull?: unknown };
    page.sockets.hand.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; bull?: unknown };
      if (m.type === "state") page.bull = m.bull;
    });
  });
  const remote = await context.newPage();
  await remote.setViewportSize(viewport);
  if (withRemote) {
    await remote.goto(`/r/${r.code}/remote`);
    await expectOpen(remote);
  }
  let nth = 0;
  let visit = 0;
  const camera = async (m: object) => {
    const bull = await tv.evaluate(() => (window as unknown as { bull: { id: string; round: number } }).bull);
    await handled(tv, "camera", { ...m, expect: { game: bull.id, turn: bull.round, darts: 0 } });
  };
  return {
    ...{ context, tv, remote, hand: r.hand },
    watches: () =>
      tv.evaluate(() => {
        const { camera } = (window as unknown as { sockets: { camera: WebSocket } }).sockets;
        const text = JSON.stringify({ type: "camera.status", status: "watching", view: "cam", measuresBull: true });
        camera.send(text);
        setInterval(() => camera.send(text), 1000);
      }),
    sees: (x: number, y = 0) =>
      camera({
        ...{ type: "throw", source: "test", dart: { segment: segmentAt(x, y), x, y, confidence: 0.9 } },
        view: { id: "cam", visit, dart: ++nth },
      }),
    seesOut: () => {
      nth = 0;
      return camera({ type: "takeout", view: { id: "cam", visit: visit++ } });
    },
  };
}

test("one tap on a name says who starts, and another one changes that", async ({ browser }) => {
  const { context, tv, remote, hand } = await evening(browser);
  await hand({ type: "game.start", config: match("Ann", "Bob") });
  await expect(title(tv)).toHaveText("One dart each");
  await expect(tv.locator(".tv-bull")).toContainText("Tap who was closest on the remote.");
  await expect(title(remote)).toHaveText("Throw for the bull");
  // Start game was there just before.
  await nameOf(remote, "Bob").click();
  await expect(remote.getByRole("button", { name: "Skip, Ann starts" })).toBeVisible();
  await noProblems(remote, "list on the remote");
  await noProblems(tv, "list on the TV");
  await shot(remote, "remote-hand");
  await shot(tv, "tv-hand");
  await expect(title(remote)).toHaveText("Throw for the bull");
  await nameOf(remote, "Ann").click();
  await expect(title(remote)).toHaveText("Ann starts");
  await expect(title(tv)).toHaveText("Ann starts");
  // Skip was where Start now is.
  await remote.getByRole("button", { name: "Start now" }).click();
  await rested(remote);
  await expect(title(remote)).toHaveText("Ann starts");
  await nameOf(remote, "Bob").click();
  await expect(title(tv)).toHaveText("Bob starts");
  await shot(remote, "remote-starts");
  // The board comes where the names were.
  await expect(remote.locator(".remote-board svg")).toBeVisible({ timeout: 8000 });
  await remote.locator(".remote-board svg").click({ position: { x: 120, y: 120 } });
  await expect(remote.getByTestId("game-player").or(remote.locator(".remote-name").first())).toContainText("Bob");
  await rested(remote);
  await expect(remote.locator(".k-slot.is-now")).toContainText("1");
  await context.close();
});

test("with a camera the screens show who throws, how far, and who starts", async ({ browser }) => {
  test.setTimeout(90_000);
  const { context, tv, remote, hand, watches, sees, seesOut } = await evening(browser);
  await watches();
  await hand({ type: "game.start", config: match("Ann", "Bob", "Cas") });
  await expect(title(tv)).toHaveText("Ann throws");
  await expect(nameOf(tv, "Ann")).toHaveClass(/is-brass/);
  await sees(20);
  await expect(title(tv)).toHaveText("Bob throws");
  await expect(nameOf(remote, "Ann")).toContainText("20 mm");
  await expect(tv.locator(".tv-bull")).toContainText(
    "Already thrown? Don't throw again. Tap who was closest on the remote.",
  );
  await expect(remote.locator(".bull-label")).toContainText("Already thrown? Don't throw again. Tap who was closest.");
  await shot(tv, "tv-throws");
  await shot(remote, "remote-throws");
  await tv.waitForTimeout(2200);
  await sees(-90);
  await tv.waitForTimeout(2200);
  await sees(0, 24);
  await expect(title(tv)).toHaveText("Who was closest?", { timeout: 5000 });
  await expect(tv.locator(".tv-bull")).toContainText("Ann and Cas are almost equally close.");
  await shot(tv, "tv-asks");
  await noProblems(remote, "question on the remote");
  await rested(remote);
  await shot(remote, "remote-asks");
  await remote.getByRole("button", { name: "Throw again" }).click();
  await expect(title(tv)).toHaveText("Throw again");
  await expect(title(remote)).toHaveText("Throw again");
  await expect(remote.locator(".bull-choice")).toContainText("Only Ann and Cas. Take the darts out first.");
  await seesOut();
  await expect(title(tv)).toHaveText("Ann throws");
  await expect(nameOf(tv, "Bob")).toHaveClass(/is-out/);
  await shot(tv, "tv-again");
  await sees(60);
  await expect(title(tv)).toHaveText("Cas throws");
  await tv.waitForTimeout(2200);
  await sees(-12);
  await expect(title(tv)).toHaveText("Cas starts", { timeout: 5000 });
  await expect(tv.locator(".tv-bull")).toContainText("Take the darts out, then the game begins.");
  await noProblems(tv, "result on the TV");
  await shot(tv, "tv-starts");
  await seesOut();
  await expect(tv.locator(".tv-thrower")).toContainText("Cas", { timeout: 8000 });
  await context.close();
});

test("back to the setup keeps the names, on the device that asked for it and on the next one", async ({ browser }) => {
  const { context, tv, remote, hand } = await evening(browser);
  await hand({ type: "game.start", config: { ...match("Ann", "Bbo"), legs: 3 } });
  const back = (page: Page) => page.getByRole("button", { name: "Back to setup" });
  await expect(back(tv)).toBeVisible();
  await rested(remote);
  await back(remote).click();
  await expect(remote.getByRole("heading", { name: "New game" })).toBeFocused();
  await expect(remote.getByLabel("Player 2 name")).toHaveValue("Bbo");
  await expect(remote.getByTestId("legs-value")).toHaveText("First to 3");
  await noProblems(remote, "setup after going back");
  // The TV shows what it did before, and its own setup begins with the same.
  await tv.getByRole("button", { name: "or set one up here" }).click();
  await expect(tv.getByLabel("Player 2 name")).toHaveValue("Bbo");
  await hand({ type: "game.start", config: match("Ann", "Bob") });
  await expect(title(tv)).toBeVisible();
  await rested(tv);
  await back(tv).click();
  await expect(tv.getByRole("heading", { name: "New game" })).toBeFocused();
  await expect(tv.getByLabel("Player 2 name")).toHaveValue("Bob");
  await expect(remote.getByLabel("Player 2 name")).toHaveValue("Bob");
  await context.close();
});

test("without a connection the names do nothing", async ({ browser }) => {
  const { context, remote, hand } = await evening(browser);
  await hand({ type: "game.start", config: match("Ann", "Bob") });
  await expect(nameOf(remote, "Ann")).toBeEnabled();
  await context.setOffline(true);
  await expect(nameOf(remote, "Ann")).toBeDisabled({ timeout: 15_000 });
  await expect(remote.getByRole("button", { name: /^Skip/ })).toBeDisabled();
  await context.setOffline(false);
  await expect(nameOf(remote, "Ann")).toBeEnabled({ timeout: 20_000 });
  await context.close();
});

const SIX = ["Bartholomeus van Dijk", "Bob", "Cas", "Dee", "Eve", "Fay"];

test("six names fit on a small phone and on the TV, which has the buttons itself without a phone", async ({
  browser,
}) => {
  const { context, tv, remote, hand } = await evening(browser, SIZES["320x568"]);
  await hand({ type: "game.start", config: match(...SIX) });
  await expect(nameOf(remote, "Fay")).toBeVisible();
  await noProblems(remote, "six names on the remote");
  // The names themselves without scrolling.
  await expect(nameOf(remote, "Fay")).toBeInViewport({ ratio: 1 });
  await shot(remote, "remote-six");
  await shot(tv, "tv-six");
  await context.close();

  const alone = await evening(browser, SIZES["320x568"], { withRemote: false });
  await alone.tv.evaluate(() => (window as unknown as { sockets: { camera: WebSocket } }).sockets.camera.close());
  await alone.hand({ type: "game.start", config: match(...SIX) });
  const skip = alone.tv.getByRole("button", { name: "Skip, Bartholome… starts" });
  await expect(skip).toBeInViewport({ ratio: 1 });
  await expect(alone.tv.locator(".tv-bull")).toContainText("Press who was closest below.");
  await noProblems(alone.tv, "six names on the TV");
  await shot(alone.tv, "tv-six-alone");
  await rested(alone.tv);
  await nameOf(alone.tv, "Eve").click();
  await expect(title(alone.tv)).toHaveText("Eve starts");
  await rested(alone.tv);
  await alone.tv.getByRole("button", { name: "Start now" }).click();
  await expect(alone.tv.locator(".tv-thrower")).toContainText("Eve");
  await alone.context.close();
});

test("a camera phone has the list beside its picture, also when people tap on it", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const other = await remoteOf(p);
  await other.say({ type: "game.start", config: match("Ann", "Bob", "Cas") });
  await expect(p.line).toHaveText("Tap who was closest.");
  await expect(p.status).toHaveText("Board found");
  await noProblems(p.camera, "list on the camera phone");
  await expect(nameOf(p.camera, "Cas")).toBeInViewport({ ratio: 1 });
  await shot(p.camera, "camera-hand");
  await rested(p.camera);
  await nameOf(p.camera, "Cas").click();
  await expect(p.status).toHaveText("The game begins");
  await shot(p.camera, "camera-starts");
  await expect(p.camera.getByTestId("camera-player")).toContainText("Cas", { timeout: 8000 });
  await p.ctx.close();

  const tapping = await phone(browser, { chose: "manual", model: false });
  const { say } = await remoteOf(tapping);
  await say({ type: "game.start", config: match("Ann", "Bob") });
  await rested(tapping.camera);
  await expect(title(tapping.camera)).toHaveText("Throw for the bull");
  await shot(tapping.camera, "camera-tapping");
  await nameOf(tapping.camera, "Bob").click();
  await expect(tapping.camera.getByTestId("camera-player")).toHaveText("Bob to throw", { timeout: 8000 });
  await tapping.ctx.close();
});
