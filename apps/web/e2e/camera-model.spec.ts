import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";
import { apiRoom, expectOpen } from "./helpers";

// A fake camera (Chromium's test pattern), allowed without a prompt.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const MODEL = `**/models/${manifest.file}`;

async function room(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 800 } });
  const scoreboard = await ctx.newPage();
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await scoreboard.getByRole("button", { name: "or set one up here" }).click();
  await scoreboard.getByLabel("Player 1 name").fill("Ann");
  await scoreboard.getByRole("button", { name: "Remove player 2" }).click();
  await scoreboard.getByRole("button", { name: "Start game" }).click();
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  return { ctx, scoreboard, code };
}

async function cameraWithModel(browser: Browser, code: string, body: Buffer): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, permissions: ["camera"] });
  await ctx.route(MODEL, (route) => route.fulfill({ status: 200, contentType: "application/octet-stream", body }));
  const camera = await ctx.newPage();
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  return camera;
}

test("with the model file on the server, the camera model scores darts and the choice is remembered", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  const select = camera.getByLabel("Scoring source");
  await expect(camera.getByRole("option", { name: "Camera model (experimental)" })).toBeEnabled();
  await expect(select).toHaveValue("manual");
  await select.selectOption("model");
  await expect(camera.getByTestId("camera-video")).toBeVisible();
  // ONNX Runtime and the model load, then the stand-in model reports the board and one dart in the bull.
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");
  // The page asks for 1080p; without a size, this camera gives 640x480.
  const size = await camera
    .getByTestId("camera-video")
    .evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]);
  expect(size).toEqual([1920, 1080]);
  // The same tip in later frames is the same dart.
  await camera.waitForTimeout(1500);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");
  // Tapping still works next to the model.
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready");

  await camera.reload();
  await expect(select).toHaveValue("model");
  await expect(camera.getByTestId("camera-video")).toBeVisible();
  await camera.context().close();
  await ctx.close();
});

test("a model file that does not load shows a detector error, and tapping still scores", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from("not a model"));
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect(camera.getByTestId("detector-status")).toHaveText("Detector error", { timeout: 30_000 });
  // The runtime loaded and tried the file: the error is about the model, not a missing script.
  await expect(camera.getByTestId("detector-message")).toContainText("no execution provider worked");
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  await camera.context().close();
  await ctx.close();
});
