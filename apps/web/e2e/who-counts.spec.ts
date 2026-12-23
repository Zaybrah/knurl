/** Whether darts count now, and if not, what to do: the camera page and the TV's lobby. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";
import { apiRoom, expectOpen, letCameraCount } from "./helpers";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/who-${name}.png` });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};

const SIZES = { "390x844": { width: 390, height: 844 }, "320x568": { width: 320, height: 568 } };
const NO_GAME = "Darts don't count yet. Start a game on the TV or a remote.";
const QUESTION = "Who counts the darts?";

/**
 * A camera phone and a TV in a new room. `model`: whether the server has one. The camera sees a drawn board: `see` says
 * whether it is in view, and the stand-in model finds a dart in it with `dart`.
 */
async function phone(
  browser: Browser,
  { viewport = SIZES["390x844"], model = true, dart = true, secure = true, chose = "" } = {},
) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, permissions: ["camera"] });
  const body = Buffer.from(fakeModel({ dart, blinded: true }));
  let downloads = 0;
  if (model)
    await ctx.route(`**/models/${manifest.file}`, (route) => {
      if (route.request().method() !== "HEAD") downloads++;
      return route.fulfill({ status: 200, contentType: "application/octet-stream", body });
    });
  await ctx.addInitScript(
    ([source, https]) => {
      if (source && !localStorage.getItem("knurl.cameraSource")) localStorage.setItem("knurl.cameraSource", source);
      if (!https) Object.defineProperty(window, "isSecureContext", { value: false });
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [1920, 1080];
      const c = canvas.getContext("2d")!;
      const page = Object.assign(window, { away: false, cameras: 0 });
      const disc = (r: number, colour: string) => {
        c.beginPath();
        c.arc(960, 540, r, 0, 7);
        c.fillStyle = colour;
        c.fill();
      };
      setInterval(() => {
        c.fillStyle = page.away ? "#e9e4da" : "#5b4a3a";
        c.fillRect(0, 0, 1920, 1080);
        if (!page.away) {
          disc(500, "#111");
          disc(407, "#2a8a52");
          disc(383, "#e8dcc0");
        }
        c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
        c.fillRect(500 + 200 * Math.random(), 60, 40, 40);
      }, 100);
      navigator.mediaDevices.getUserMedia = () => {
        page.cameras++;
        return Promise.resolve(canvas.captureStream(10));
      };
    },
    [chose, secure] as const,
  );
  const tv = await ctx.newPage();
  await tv.setViewportSize({ width: 1280, height: 720 });
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const camera = await ctx.newPage();
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  const start = async () => {
    await tv.getByRole("button", { name: "or set one up here" }).click();
    await tv.getByRole("button", { name: "Start game" }).click();
  };
  return {
    ...{ ctx, tv, camera, code, start },
    status: camera.getByTestId("detector-status"),
    counts: camera.getByTestId("does-it-count"),
    bar: camera.getByTestId("phone-bar"),
    panel: camera.getByTestId("tapping-panel"),
    question: camera.getByRole("heading", { name: QUESTION }),
    downloads: () => downloads,
    cameras: () => camera.evaluate(() => (window as unknown as { cameras: number }).cameras),
    see: (board: boolean) => camera.evaluate((b) => void Object.assign(window, { away: !b }), board),
  };
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`asks once who counts the darts, and starts nothing before that: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport });
    await expect(p.question).toBeVisible();
    await noProblems(p.camera, "question");
    await shot(p.camera, `question-${size}`);
    await p.camera.waitForTimeout(500);
    expect([p.downloads(), await p.cameras()]).toEqual([0, 0]);
    // Also in the middle of a game.
    await p.start();
    await p.camera.reload();
    await expect(p.question).toBeVisible();
    await expect(p.camera.getByRole("button", { name: "Darts out" })).toHaveCount(0);

    await letCameraCount(p.camera);
    await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
    await expect(p.question).toHaveCount(0);
    await p.camera.reload();
    await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
    // It can be changed later, and that is remembered too.
    await p.camera.getByText("Camera settings", { exact: true }).click();
    await p.camera.getByLabel("Scoring source").selectOption({ label: "Tap in the darts myself" });
    await expect(p.panel).toBeVisible();
    await p.camera.reload();
    await expect(p.panel).toBeVisible();
    await expect(p.question).toHaveCount(0);
    await p.ctx.close();
  });

  test(`says that the camera isn't counting while someone taps: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport });
    await p.camera.getByRole("button", { name: "Tap in the darts myself" }).click();
    await expect(p.bar).toContainText(`Room ${p.code} · Tapping`);
    await expect(p.panel.getByRole("heading")).toHaveText("The camera isn't counting");
    await expect(p.camera.getByText(NO_GAME)).toBeVisible();
    await noProblems(p.camera, "tapping without a game");
    await shot(p.camera, `tapping-no-game-${size}`);
    await p.start();
    await expect(p.panel).toContainText("Tap each dart on the board below.");
    await expect(p.camera.getByText(NO_GAME)).toHaveCount(0);
    // Nothing that suggests otherwise.
    await expect(p.camera.locator("video")).toHaveCount(0);
    await expect(p.camera.getByText("Ready")).toHaveCount(0);
    await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect(p.tv.getByText("Dart 2 of 3")).toBeVisible();
    expect([p.downloads(), await p.cameras()]).toEqual([0, 0]);
    await noProblems(p.camera, "tapping");
    await shot(p.camera, `tapping-${size}`);
    await letCameraCount(p.camera);
    await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
    await p.ctx.close();
  });

  test(`says that darts don't count without a game, also when it sees one: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await expect(p.counts).toHaveText(NO_GAME);
    await expect(p.camera.getByText("The real 20 must be between the long lines", { exact: false })).toBeVisible();
    await noProblems(p.camera, "no game");
    await shot(p.camera, `no-game-${size}`);
    // Also with the board out of view.
    await p.see(false);
    await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
    await expect(p.counts).toHaveText(NO_GAME);
    await p.ctx.close();

    const thrown = await phone(browser, { viewport, chose: "model" });
    await expect(thrown.counts).toHaveText("Dart seen, but there's no game. Take it out, then start one.", {
      timeout: 30_000,
    });
    await expect(thrown.camera.locator(".camera-lines__dart")).toHaveCount(1);
    await noProblems(thrown.camera, "a dart without a game");
    await shot(thrown.camera, `dart-no-game-${size}`);
    await thrown.ctx.close();
  });
}

test("says when the camera can't count here, and asks nothing then", async ({ browser }) => {
  const none = await phone(browser, { model: false });
  await expect(none.panel.getByRole("heading")).toHaveText("The camera can't count on this server");
  await expect(none.panel.getByRole("paragraph")).toHaveText("Its model isn't installed.");
  await expect(none.panel.getByRole("button")).toHaveCount(0);
  await none.start();
  await expect(none.panel.getByRole("paragraph")).toHaveText(
    "Its model isn't installed. Tap each dart on the board below.",
  );
  await shot(none.camera, "no-model-390x844");
  await expect(none.question).toHaveCount(0);
  // Nothing was chosen, so it is asked once the server has the model.
  expect(await none.camera.evaluate(() => localStorage.getItem("knurl.cameraSource"))).toBeNull();
  await none.ctx.close();

  const open = await phone(browser, { secure: false });
  await expect(open.panel.getByRole("heading")).toHaveText("The camera can't count here");
  await expect(open.panel.getByRole("paragraph")).toHaveText("It needs a secure (HTTPS) connection.");
  await expect(open.question).toHaveCount(0);
  await open.ctx.close();
});

test("says after a game that darts don't count until the next one", async ({ browser }) => {
  for (const chose of ["model", "manual"]) {
    const p = await phone(browser, { chose, dart: false });
    await p.tv.getByRole("button", { name: "or set one up here" }).click();
    await p.tv.getByRole("radio", { name: "301" }).click();
    await p.tv.getByRole("button", { name: "Remove player 2" }).click();
    await p.tv.getByRole("button", { name: "Start game" }).click();
    const remote = await p.ctx.newPage();
    await remote.goto(`/r/${p.code}/remote`);
    await expectOpen(remote);
    await remote.getByText("Type a dart", { exact: true }).click();
    for (const visit of [
      ["T20", "T20", "T20"],
      ["T20", "T11", "D14"],
    ]) {
      for (const dart of visit) {
        await remote.getByRole("textbox", { name: "Type a dart" }).fill(dart);
        await remote.getByRole("button", { name: "Enter", exact: true }).click();
      }
      if (visit[1] === "T20") await remote.getByRole("button", { name: "Next player" }).click();
    }
    await expect(p.camera.getByText("Darts don't count until the next game.")).toBeVisible();
    await expect(p.camera.getByText(NO_GAME)).toHaveCount(0);
    await shot(p.camera, `after-game-${chose}-390x844`);
    await p.ctx.close();
  }
});

test("the TV says of each camera whether it counts, and nowhere that it is ready", async ({ browser }) => {
  const p = await phone(browser, { chose: "model", dart: false });
  const top = p.tv.getByTestId("device-camera");
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const devices = p.tv.locator(".tv-device");
  await expect(devices.filter({ hasText: "Counts darts once a game starts" })).toHaveCount(1);
  const other = await browser.newContext();
  const tapping = await other.newPage();
  await tapping.goto(`/r/${p.code}/camera`);
  await expectOpen(tapping);
  await expect(devices.filter({ hasText: "Scores by tapping" })).toHaveCount(1);
  await expect(p.tv.getByText("Ready")).toHaveCount(0);
  await expect(p.tv.getByText("Connected", { exact: true })).toHaveCount(3);
  await noProblems(p.tv, "lobby");
  await shot(p.tv, "lobby-1280");
  await p.start();
  await expect(top).toHaveText("2 cameras");
  await p.camera.close();
  await expect(top).toHaveText("Camera: tapping");
  await shot(p.tv, "tv-tapping-1280");
  await other.close();
  await p.ctx.close();
});
