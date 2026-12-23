import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Browser, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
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

async function cameraWithModel(
  browser: Browser,
  code: string,
  body: Buffer,
  { viewport = { width: 412, height: 900 }, sendModel = Promise.resolve() } = {},
): Promise<Page> {
  const ctx = await browser.newContext({ viewport, permissions: ["camera"] });
  await ctx.route(MODEL, async (route) => {
    // The page asks whether there is a model at once; the file itself can come later.
    if (route.request().method() !== "HEAD") await sendModel;
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
  const camera = await ctx.newPage();
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  return camera;
}

/** Scoring source, the detector's message and the camera log, while the model scores. */
const openSettings = (camera: Page) => camera.getByText("Camera settings", { exact: true }).click();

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

/** A moment to wait for, and to say that it has come. */
function moment() {
  let come!: () => void;
  const wait = new Promise<void>((resolve) => (come = resolve));
  return { wait, come };
}

test("the camera model scores with the camera picture scrolled out of view", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const model = moment();
  const options = { viewport: { width: 320, height: 640 }, sendModel: model.wait };
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()), options);
  await camera.getByLabel("Scoring source").selectOption("model");
  const video = camera.getByTestId("camera-video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  // Browsers pause some videos that are scrolled out of view, a moment later.
  await expect(video).toBeInViewport();
  await camera.waitForTimeout(500);
  await camera.evaluate(() => {
    document.body.style.paddingBottom = "1500px";
    scrollTo(0, 1500);
  });
  await expect(video).not.toBeInViewport();
  await camera.waitForTimeout(1500);
  model.come();
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451", { timeout: 30_000 });
  await camera.waitForTimeout(4000);
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready");
  await expect(video).not.toBeInViewport();
  await camera.context().close();
  await ctx.close();
});

test("a frozen camera picture shows as paused, and scoring starts once it moves", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const model = moment();
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()), { sendModel: model.wait });
  const status = camera.getByTestId("detector-status");
  const video = camera.getByTestId("camera-video");
  /** The browser pauses the video and doesn't let the page start it again. */
  const freeze = () =>
    video.evaluate((v: HTMLVideoElement) => {
      v.play = () => new Promise(() => {});
      v.pause();
    });
  const unfreeze = () =>
    video.evaluate((v: HTMLVideoElement) => {
      delete (v as { play?: unknown }).play;
      return v.play();
    });
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await freeze();
  model.come();
  await expect(status).toHaveText("Camera paused", { timeout: 30_000 });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  await unfreeze();
  await expect(status).toHaveText("Ready");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");

  await freeze();
  await expect(status).toHaveText("Camera paused", { timeout: 10_000 });
  await unfreeze();
  await expect(status).toHaveText("Ready");
  // Paused by the browser and free to go on: the page starts it again itself.
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
  await camera.context().close();
  await ctx.close();
});

test("in a browser that doesn't report frames, a frozen picture confirms no dart, and a moving one does", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const model = moment();
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()), { sendModel: model.wait });
  const video = camera.getByTestId("camera-video");
  await camera.evaluate(() => {
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: 0 }) as VideoPlaybackQuality;
  });
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  // The picture stands still, but the video says that it is playing.
  await video.evaluate((v: HTMLVideoElement) => {
    v.play = () => new Promise(() => {});
    v.pause();
    Object.defineProperty(v, "paused", { get: () => false, configurable: true });
    Object.defineProperty(v, "currentTime", { get: () => performance.now() / 1000, configurable: true });
  });
  model.come();
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 30_000 });
  await camera.waitForTimeout(2000);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  await video.evaluate((v: HTMLVideoElement) => {
    for (const key of ["play", "paused", "currentTime"]) Reflect.deleteProperty(v, key);
    return v.play();
  });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");
  await camera.context().close();
  await ctx.close();
});

/**
 * A camera page in a browser that doesn't report frames, with a drawn picture for a camera. `draw` puts a dart of 60
 * pixels in it, well away from the middle; `noise` changes about 1% of the picture all the time.
 */
async function cameraWithDrawing(browser: Browser, code: string, noise: boolean) {
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  await camera.evaluate((withNoise) => {
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: 0 }) as VideoPlaybackQuality;
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1920, 1080];
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#246";
    context.fillRect(0, 0, 1920, 1080);
    const page = window as unknown as { drawDart: (x: number) => void };
    page.drawDart = (x) => {
      context.fillStyle = "#fff";
      context.fillRect(x, 850, 60, 60);
    };
    if (withNoise) {
      setInterval(() => {
        for (let i = 0; i < 200; i++) {
          context.fillStyle = `rgb(36 ${60 + Math.floor(Math.random() * 16)} 102)`;
          context.fillRect(Math.random() * 1920, Math.random() * 1080, 10, 10);
        }
      }, 100);
    }
    navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(10));
  }, noise);
  await camera.getByLabel("Scoring source").selectOption("model");
  return {
    camera,
    draw: (x: number) =>
      camera.evaluate((at) => (window as unknown as { drawDart: (x: number) => void }).drawDart(at), x),
  };
}

test("in a browser that doesn't report frames, a change anywhere on the board is looked at", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const { camera, draw } = await cameraWithDrawing(browser, code, false);
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 30_000 });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  // One look for each new picture, and a dart counts after three.
  for (const x of [600, 670, 740]) {
    await draw(x);
    await camera.waitForTimeout(800);
  }
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");
  await camera.context().close();
  await ctx.close();
});

test("in a browser that doesn't report frames, a still board with a little noise keeps scoring", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const { camera } = await cameraWithDrawing(browser, code, true);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451", { timeout: 30_000 });
  for (let i = 0; i < 5; i++) {
    await camera.waitForTimeout(1000);
    await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 1 });
  }
  await camera.context().close();
  await ctx.close();
});

test("a video that keeps being paused is started again at most once a second", async ({ browser }) => {
  const { ctx, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
  const tries = await camera.getByTestId("camera-video").evaluate(async (v: HTMLVideoElement) => {
    let count = 0;
    v.play = () => {
      count++;
      setTimeout(() => v.dispatchEvent(new Event("pause")));
      return Promise.resolve();
    };
    v.pause();
    await new Promise((done) => setTimeout(done, 4500));
    return count;
  });
  expect(tries).toBeGreaterThanOrEqual(3);
  expect(tries).toBeLessThanOrEqual(6);
  await camera.context().close();
  await ctx.close();
});

test("the camera page tells the room whether it sees the board, and says so when it only taps", async ({ browser }) => {
  const { ctx, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  const sent: string[] = [];
  camera.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const m = JSON.parse(String(payload)) as { type: string; status?: string };
      if (m.type === "camera.status") sent.push(m.status!);
    }),
  );
  await camera.reload();
  await expect.poll(() => sent).toEqual(["off"]);
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect.poll(() => sent.at(-1)).toBe("watching");
  // Repeated, also when nothing changes.
  const before = sent.length;
  await camera.waitForTimeout(7000);
  expect(sent.length - before).toBeGreaterThanOrEqual(2);
  expect(sent.length - before).toBeLessThanOrEqual(3);

  // After a reload it never says that it only taps.
  sent.length = 0;
  await camera.reload();
  await expect.poll(() => sent.at(-1), { timeout: 30_000 }).toBe("watching");
  expect(sent).not.toContain("off");

  // A frozen picture is no board, as far as the room is concerned.
  await camera.getByTestId("camera-video").evaluate((v: HTMLVideoElement) => {
    v.play = () => new Promise(() => {});
    v.pause();
  });
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 10_000 });
  await expect.poll(() => sent.at(-1)).toBe("no-board");
  await openSettings(camera);
  await camera.getByLabel("Scoring source").selectOption("manual");
  await expect.poll(() => sent.at(-1)).toBe("off");
  await camera.context().close();
  await ctx.close();
});

test("a camera log records only when asked, goes on after a reload, and is saved and deleted by hand", async ({
  browser,
}) => {
  const { ctx, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  await expect(camera.getByTestId("camera-log")).toHaveCount(0);
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(camera.getByTestId("log-recording")).toHaveCount(0);
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await expect(camera.getByRole("button", { name: /Save log/ })).toHaveCount(0);

  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(camera.getByTestId("log-recording")).toBeVisible();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  // Stored every few seconds.
  await expect(camera.getByRole("button", { name: /Save log/ })).toBeVisible({ timeout: 10_000 });
  await camera.reload();
  await expect(camera.getByTestId("log-recording")).toBeVisible();
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Stop recording" }).click();
  await expect(camera.getByTestId("log-recording")).toHaveCount(0);

  const download = camera.waitForEvent("download");
  await camera.getByRole("button", { name: /Save log/ }).click();
  await expect(camera.getByText(/in your downloads/)).toBeVisible();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^knurl-camera-log-[\d-]+\.jsonl$/);
  const text = await readFile(await file.path(), "utf8");
  const types = text
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { type: string }).type);
  expect(types.filter((t) => t === "start")).toHaveLength(2);
  for (const type of ["camera", "frame", "sent", "state", "stop"]) expect(types).toContain(type);
  expect(text).not.toContain("Ann");
  expect(text).not.toContain(code);

  camera.on("dialog", (d) => void d.accept());
  await camera.getByRole("button", { name: "Delete log" }).click();
  await expect(camera.getByRole("button", { name: /Save log/ })).toHaveCount(0);
  await camera.context().close();
  await ctx.close();
});

test("a camera log that can't be stored says so, and scoring goes on", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  await camera.evaluate(() => {
    IDBObjectStore.prototype.add = () => {
      throw new DOMException("The storage is full", "QuotaExceededError");
    };
  });
  await camera.getByLabel("Scoring source").selectOption("model");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451", { timeout: 30_000 });
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(camera.getByTestId("log-recording")).toHaveText("Recording log");
  await expect(camera.getByTestId("log-recording")).toHaveText("Log stopped", { timeout: 10_000 });
  await expect(camera.getByTestId("camera-log").getByRole("alert")).toContainText("this phone can't store the log");
  await expect(camera.getByRole("button", { name: "Start recording" })).toBeVisible();

  await expect(camera.getByTestId("detector-status")).toHaveText("Ready");
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  // The model sees its dart as before, now in the next visit or not at all; the page itself still works.
  await expect(camera.getByTestId("detector-status")).toHaveText("Ready");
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
