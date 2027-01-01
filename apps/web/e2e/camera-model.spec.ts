import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Browser, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { dartsInScene, putDart } from "./drawn-dart";
import { fakeModel } from "./fake-model";
import { apiRoom, expectOpen, SEES_BOARD, letCameraCount } from "./helpers";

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
  await dartsInScene(ctx);
  await ctx.addInitScript(() => {
    const page = window as unknown as { seesDart: () => boolean };
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1920, 1080];
    const c = canvas.getContext("2d")!;
    setInterval(() => {
      c.fillStyle = "#246";
      c.fillRect(0, 0, 1920, 1080);
      c.fillStyle = page.seesDart() ? "#fff" : "#111";
      c.fillRect(930, 510, 60, 60);
      // A live camera is never perfectly still.
      for (let i = 0; i < 200; i++) {
        c.fillStyle = `rgb(36 ${60 + Math.floor(Math.random() * 16)} 102)`;
        c.fillRect(Math.random() * 850, Math.random() * 1080, 10, 10);
      }
    }, 100);
    navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(10));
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
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  const select = camera.getByLabel("Scoring source");
  await letCameraCount(camera);
  await expect(camera.getByTestId("camera-video")).toBeVisible();
  // ONNX Runtime and the model load, then the stand-in model reports the board and one dart in the bull.
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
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
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);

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
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })), options);
  await letCameraCount(camera);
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
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
  await expect(video).not.toBeInViewport();
  await camera.context().close();
  await ctx.close();
});

test("Darts out clears the camera's own count, and doesn't count a dart again that is still there", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  await letCameraCount(camera);
  const rings = camera.locator(".camera-lines__dart");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451", { timeout: 30_000 });
  await expect(rings).toHaveCount(1);
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  await expect(rings).toHaveCount(0);
  await camera.waitForTimeout(2000);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");
  await expect(rings).toHaveCount(0);
  // Taken out, and a while later a new dart in the same place.
  await putDart(camera, false);
  await camera.waitForTimeout(6000);
  await putDart(camera, true);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("401");
  await camera.context().close();
  await ctx.close();
});

test("something that always looks like a dart doesn't keep the camera from counting after Darts out", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel()));
  await letCameraCount(camera);
  const status = camera.getByTestId("detector-status");
  await expect(status).toHaveText("Take old darts out", { timeout: 30_000 });
  await camera.waitForTimeout(3000);
  await expect(status).toHaveText("Take old darts out");
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(status).toHaveText("Counting darts");
  await camera.waitForTimeout(2000);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  await expect(status).toHaveText("Counting darts");
  await camera.context().close();
  await ctx.close();
});

test("a frozen camera picture shows as paused, and scoring starts once it moves", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const model = moment();
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })), {
    sendModel: model.wait,
  });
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
  await letCameraCount(camera);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await freeze();
  model.come();
  await expect(status).toHaveText("Camera paused", { timeout: 30_000 });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  await unfreeze();
  await expect(status).toHaveText(SEES_BOARD);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451");

  await freeze();
  await expect(status).toHaveText("Camera paused", { timeout: 10_000 });
  await unfreeze();
  await expect(status).toHaveText(SEES_BOARD);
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
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })), {
    sendModel: model.wait,
  });
  const video = camera.getByTestId("camera-video");
  await camera.evaluate(() => {
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: 0 }) as VideoPlaybackQuality;
  });
  await letCameraCount(camera);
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
 * A camera page in a browser that doesn't report frames, with a drawn picture for a camera. `draw` changes 60 pixels of
 * it, well away from the middle, and puts a dart in the middle or not; `noise` changes about 1% of the picture all the time.
 */
async function cameraWithDrawing(browser: Browser, code: string, noise: boolean) {
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  await camera.evaluate((withNoise) => {
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ totalVideoFrames: 0 }) as VideoPlaybackQuality;
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1920, 1080];
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#246";
    context.fillRect(0, 0, 1920, 1080);
    const page = window as unknown as { change: (x: number, dart: boolean) => void; seesDart: () => boolean };
    const middle = (dart: boolean) => {
      context.fillStyle = dart ? "#fff" : "#111";
      context.fillRect(930, 510, 60, 60);
    };
    page.change = (x, dart) => {
      context.fillStyle = "#fff";
      context.fillRect(x, 850, 60, 60);
      middle(dart);
    };
    if (withNoise) {
      setInterval(() => {
        for (let i = 0; i < 200; i++) {
          context.fillStyle = `rgb(36 ${60 + Math.floor(Math.random() * 16)} 102)`;
          context.fillRect(Math.random() * 1920, Math.random() * 1080, 10, 10);
        }
        middle(page.seesDart());
      }, 100);
    }
    navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(10));
  }, noise);
  await letCameraCount(camera);
  return {
    camera,
    draw: (x: number, dart: boolean) =>
      camera.evaluate(([at, d]) => (window as unknown as { change: (x: number, d: boolean) => void }).change(at, d), [
        ...[x, dart],
      ] as [number, boolean]),
  };
}

test("in a browser that doesn't report frames, a change anywhere on the board is looked at", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const { camera, draw } = await cameraWithDrawing(browser, code, false);
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 30_000 });
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  // One look for each new picture. The board counts as empty after five, and then a dart after three.
  for (let i = 0; i < 9; i++) {
    await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
    await draw(450 + 70 * i, i > 5);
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
    await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 1 });
  }
  await camera.context().close();
  await ctx.close();
});

test("a video that keeps being paused is started again at most once a second", async ({ browser }) => {
  const { ctx, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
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
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  const sent: string[] = [];
  camera.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const m = JSON.parse(String(payload)) as { type: string; status?: string };
      if (m.type === "camera.status") sent.push(m.status!);
    }),
  );
  await camera.reload();
  await expect.poll(() => sent).toEqual(["off"]);
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await expect.poll(() => sent.at(-1)).toBe("watching");
  // Repeated, also when nothing changes.
  const before = sent.length;
  await camera.waitForTimeout(7000);
  expect(sent.length - before).toBeGreaterThanOrEqual(2);
  expect(sent.length - before).toBeLessThanOrEqual(3);

  // After a reload it never says that it only taps. In a new turn: it would leave the rest of this one to people.
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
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
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  await expect(camera.getByTestId("camera-log")).toHaveCount(0);
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await expect(camera.getByTestId("log-recording")).toHaveCount(0);
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await expect(camera.getByRole("button", { name: /Save log/ })).toHaveCount(0);

  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(camera.getByTestId("log-recording")).toBeVisible();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  // Stored every few seconds.
  await expect(camera.getByRole("button", { name: /Save log/ })).toBeVisible({ timeout: 10_000 });
  // It would leave the rest of this turn to people.
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  await camera.reload();
  await expect(camera.getByTestId("log-recording")).toBeVisible();
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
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

test("a saved camera log of two games has nothing in it to look up the games, the room or the people", async ({
  browser,
}) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  // A log from the first version, which held game ids.
  await camera.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const r = indexedDB.open("knurl-camera-log", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("pieces").add('{"game":"g_old"}\n', [1, 17]);
        r.onsuccess = () => {
          r.result.close();
          resolve();
        };
      }),
  );
  /** Every id, name and code that goes over the camera's connection. */
  const secrets = new Set<string>([code]);
  const collect = (value: unknown, key = ""): void => {
    if (Array.isArray(value)) value.forEach((v) => collect(v, key));
    else if (value !== null && typeof value === "object") Object.entries(value).forEach(([k, v]) => collect(v, k));
    else if (typeof value === "string" && /^(id|op|after|game|view|clientId|name|players|room|pending)$/.test(key))
      secrets.add(value);
  };
  camera.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => collect(JSON.parse(String(payload))));
    socket.on("framereceived", ({ payload }) => collect(JSON.parse(String(payload))));
  });
  await camera.reload();
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  expect(await camera.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([
    "knurl-camera-log-2",
  ]);
  await expect(camera.locator(".k-slot").first()).toContainText("DB");
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();

  // Someone else's program in the room, with its own ids and names in everything it can fill in.
  const games = await scoreboard.evaluate(async (roomCode) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((resolve) => (ws.onopen = resolve));
    const seen: string[] = [];
    let next = () => {};
    let last: { id: string; summary: { turnIndex: number } } | null = null;
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(String(data)) as { type: string; game?: typeof last };
      if (m.type !== "state") return;
      last = m.game ?? null;
      if (last && seen.at(-1) !== last.id) seen.push(last.id);
      next();
    };
    const send = (m: object) =>
      new Promise<void>((resolve) => {
        next = resolve;
        ws.send(JSON.stringify(m));
      });
    await send({ type: "hello", protocol: 4, room: roomCode, role: "remote", name: "Zoes tablet" });
    await send({ type: "takeout", id: "zoe-1", op: "zoe-1" });
    await send({ type: "game.start", id: "zoe-2", config: { kind: "x01", players: ["Zoe", "Bob"], startScore: 301 } });
    const at = (darts: number) => ({ game: last!.id, turn: 0, darts });
    const dart = { segment: "S5" };
    await send({ type: "throw", id: "zoe-3", op: "zoe-3", dart, source: "zoe-camera", expect: at(0) });
    await send({ type: "correct", id: "zoe-4", turn: 0, index: 0, dart: { segment: "S1" } });
    await send({ type: "undo", id: "zoe-5" });
    ws.close();
    return seen;
  }, code);
  expect(games).toHaveLength(2);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("301");
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(camera.locator(".k-slot").first()).toContainText("Miss", { ignoreCase: true });

  await camera.getByRole("button", { name: "Stop recording" }).click();
  const download = camera.waitForEvent("download");
  await camera.getByRole("button", { name: /Save log/ }).click();
  const text = await readFile(await (await download).path(), "utf8");
  const lines = text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string; game?: number; cause?: { type: string; source?: string } });
  // Both games are in it, and everything that was done.
  expect([...new Set(lines.flatMap((l) => l.game ?? []))]).toEqual([1, 2]);
  const causes = lines.flatMap((l) => l.cause?.type ?? []);
  for (const type of ["throw", "takeout", "game.start", "correct"]) expect(causes).toContain(type);
  expect(lines.flatMap((l) => l.cause?.source ?? [])).toContain("other");

  for (const secret of [...games, "Zoe", "Zoes tablet", "zoe-3", "Bob", "Ann"]) expect([...secrets]).toContain(secret);
  // As a whole word: a name of a few letters can be a part of another word.
  const words = new Set(text.match(/[\w-]+/g));
  for (const secret of secrets) for (const word of secret.split(/\s+/)) expect(words).not.toContain(word);
  // Nor anything else that looks like an id. The times are only digits.
  expect(text).not.toMatch(/zoe|g_|\b(?=\d*[a-f])[0-9a-f]{12,}\b/i);

  // The old address, which needed no room code, is gone. The page itself uses the room's.
  for (const id of games) expect((await camera.request.get(`/api/games/${id}`)).status()).toBe(404);
  await camera.context().close();
  await ctx.close();
});

test("a camera log that can't be stored says so, and scoring goes on", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: "drawn" })));
  await camera.evaluate(() => {
    IDBObjectStore.prototype.add = () => {
      throw new DOMException("The storage is full", "QuotaExceededError");
    };
  });
  await letCameraCount(camera);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("451", { timeout: 30_000 });
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(camera.getByTestId("log-recording")).toHaveText("Recording log");
  await expect(camera.getByTestId("log-recording")).toHaveText("Log stopped", { timeout: 10_000 });
  await expect(camera.getByTestId("camera-log").getByRole("alert")).toContainText("this phone can't store the log");
  await expect(camera.getByRole("button", { name: "Start recording" })).toBeVisible();

  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  // The model sees its dart as before, now in the next visit or not at all; the page itself still works.
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
  await camera.context().close();
  await ctx.close();
});

/** Darts tapped on the camera page still reach the scoreboard, and the model still sees the board. */
async function scores(camera: Page, scoreboard: Page, round: number) {
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText(`Round ${round}`);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
}

async function recordingCamera(browser: Browser, code: string, prepare: () => void) {
  const camera = await cameraWithModel(browser, code, Buffer.from(fakeModel({ dart: false })));
  await camera.addInitScript(prepare);
  await camera.reload();
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(camera.getByTestId("log-recording")).toHaveText("Recording log");
  /** How often recording started, and how many seconds of it are in the file. */
  const saved = async () => {
    const download = camera.waitForEvent("download");
    await camera.getByRole("button", { name: /Save log/ }).click();
    const lines = (await readFile(await (await download).path(), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { t: number; type: string });
    const frames = lines.filter((l) => l.type === "frame");
    const gaps = frames.slice(1).map((l, i) => l.t - frames[i]!.t);
    return { starts: lines.filter((l) => l.type === "start").length, gap: Math.max(...gaps), last: frames.at(-1)!.t };
  };
  return { camera, saved };
}

test("a camera log goes on when the browser closes its storage connection", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const { camera, saved } = await recordingCamera(browser, code, () => {
    const page = Object.assign(window, { connections: [] as IDBDatabase[] });
    const transaction: IDBDatabase["transaction"] = Reflect.get(IDBDatabase.prototype, "transaction");
    IDBDatabase.prototype.transaction = function (...args) {
      if (!page.connections.includes(this)) page.connections.push(this);
      return transaction.apply(this, args);
    };
  });
  /** What Safari does in the background. Returns how many connections there have been. */
  const close = () =>
    camera.evaluate(() => {
      const { connections } = window as unknown as { connections: IDBDatabase[] };
      connections.forEach((c) => c.close());
      return connections.length;
    });
  await expect(camera.getByRole("button", { name: /Save log/ })).toBeVisible({ timeout: 10_000 });
  expect(await close()).toBe(1);
  const closed = await camera.evaluate(() => Date.now());
  await scores(camera, scoreboard, 2);
  for (let i = 0; i < 8; i++) {
    await camera.waitForTimeout(1000);
    await expect(camera.getByTestId("log-recording")).toHaveText("Recording log", { timeout: 1 });
  }
  // Closed again, and now the first to notice is saving.
  expect(await close()).toBe(2);
  const { starts, gap, last } = await saved();
  expect(starts).toBe(1);
  expect(gap).toBeLessThan(1500);
  expect(last).toBeGreaterThan(closed + 7000);
  await expect(camera.getByTestId("log-recording")).toHaveText("Recording log");
  await camera.context().close();
  await ctx.close();
});

test("a camera log says so when the storage never answers, and goes on when it does", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const { camera, saved } = await recordingCamera(browser, code, () => {
    // Opening the database takes until `answer` is called.
    const page = window as unknown as { answer: () => void };
    const answered = new Promise<void>((resolve) => (page.answer = resolve));
    const open: IDBFactory["open"] = Reflect.get(IDBFactory.prototype, "open");
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      Object.defineProperty(request, "onsuccess", {
        set: (handler: (e: Event) => void) =>
          request.addEventListener("success", (e) => void answered.then(() => handler(e))),
      });
      return request;
    };
  });
  const label = camera.getByTestId("log-recording");
  await expect(label).toHaveText("Log stopped", { timeout: 25_000 });
  await expect(camera.getByTestId("camera-log").getByRole("alert")).toContainText("storage doesn't respond");
  await scores(camera, scoreboard, 2);
  await camera.evaluate(() => (window as unknown as { answer: () => void }).answer());
  await expect(label).toHaveText("Recording log");
  await expect(camera.getByTestId("camera-log").getByRole("alert")).toHaveCount(0);
  await scores(camera, scoreboard, 3);
  await camera.waitForTimeout(1000);
  expect((await saved()).starts).toBe(2);
  await camera.context().close();
  await ctx.close();
});

test("after deleting a camera log while the storage doesn't answer, nothing is recorded, also after a reload", async ({
  browser,
}) => {
  const { ctx, code } = await room(browser);
  const { camera } = await recordingCamera(browser, code, () => {
    // Nothing is stored between `hold` and `answer`.
    const page = Object.assign(window, { hold: () => {}, answer: () => {} });
    let answered = Promise.resolve();
    page.hold = () => void (answered = new Promise((resolve) => (page.answer = resolve)));
    const add: IDBObjectStore["add"] = Reflect.get(IDBObjectStore.prototype, "add");
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      const wait = answered;
      Object.defineProperty(request, "onsuccess", {
        set: (handler: (e: Event) => void) =>
          request.addEventListener("success", (e) => void wait.then(() => handler(e))),
      });
      return request;
    };
  });
  const call = (what: "hold" | "answer") =>
    camera.evaluate((w) => (window as unknown as Record<string, () => void>)[w]!(), what);
  const label = camera.getByTestId("log-recording");
  const save = camera.getByRole("button", { name: /Save log/ });
  await expect(save).toBeVisible({ timeout: 10_000 });
  await call("hold");
  await expect(label).toHaveText("Log stopped", { timeout: 25_000 });
  camera.on("dialog", (d) => void d.accept());
  await camera.getByRole("button", { name: "Delete log" }).click();
  await call("answer");
  await expect(save).toHaveCount(0);
  await expect(label).toHaveCount(0);

  const nothing = async () => {
    await camera.waitForTimeout(6500);
    await expect(label).toHaveCount(0);
    await expect(save).toHaveCount(0);
  };
  await nothing();
  await camera.reload();
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await openSettings(camera);
  await camera.getByText("Camera log", { exact: true }).click();
  await nothing();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await expect(label).toHaveText("Recording log");
  await expect(save).toBeVisible({ timeout: 10_000 });
  await camera.context().close();
  await ctx.close();
});

test("a model file that does not load shows a detector error, and tapping still scores", async ({ browser }) => {
  const { ctx, scoreboard, code } = await room(browser);
  const camera = await cameraWithModel(browser, code, Buffer.from("not a model"));
  const reports: { message: string; route: string }[] = [];
  camera.on("request", (r) => {
    if (r.url().endsWith("/api/client-errors")) reports.push(r.postDataJSON() as (typeof reports)[number]);
  });
  await letCameraCount(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText("Detector error", { timeout: 30_000 });
  // First in the build that this browser should have, and then in the one that works in every browser.
  await expect.poll(() => reports.length).toBe(2);
  const why = "failed \\((has|no) WebGPU\\): no execution provider";
  expect(reports[0]!.message).toMatch(new RegExp(`^Camera model: starting the model in the jspi build ${why}`));
  expect(reports[1]!.message).toMatch(new RegExp(`^Camera model: starting the model ${why}`));
  expect(reports.map((r) => r.route)).toEqual(["/r/:code/camera", "/r/:code/camera"]);
  expect(JSON.stringify(reports)).not.toContain(code);
  // The runtime loaded and tried the file: the error is about the model, not a missing script.
  await expect(camera.getByTestId("detector-message")).toContainText("no execution provider worked");
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  // Not the round: after a while the TV says there that the camera can't see the board.
  const state = scoreboard.locator(".tv-state");
  await expect(state).toHaveText("Take the darts out");
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(state).toHaveText("Dart 1 of 3");
  await camera.context().close();
  await ctx.close();
});
