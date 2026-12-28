/**
 * The camera page while the camera model scores: what is on the first screen, what must not move, and what the
 * picture shows. SHOTS=<folder> saves screenshots.
 */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { dartsInScene, putDart } from "./drawn-dart";
import { fakeModel, SMALL } from "./fake-model";
import { apiRoom, expectOpen, SEES_BOARD } from "./helpers";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/camera-${name}.png` });
};

interface Options {
  width: number;
  height: number;
  names?: string[];
  game?: "501" | "Cricket";
  /** Put a dart in the bull. */
  dart?: boolean;
  /** See fakeModel. */
  oval?: number;
}

/** A camera page that scores with the model, with a drawn board for a camera. The game hasn't started yet. */
async function open(
  browser: Browser,
  { width, height, names = ["Sanne", "Bob"], game = "501", dart = false, oval = 1 }: Options,
) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    permissions: ["camera"],
    // A test can change the app's own files on their way.
    serviceWorkers: "block",
  });
  const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true, small: true, oval }));
  await ctx.route(`**/models/${manifest.file}`, (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body }),
  );
  await dartsInScene(ctx, dart);
  const scene = { small: SMALL, oval };
  await ctx.addInitScript(({ small, oval }) => {
    localStorage.setItem("knurl.cameraSource", "model");
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1920, 1080];
    const c = canvas.getContext("2d")!;
    const page = Object.assign(window as unknown as { seesDart: () => boolean }, {
      ...{ away: false, small: false, lamp: false, pale: false, cameras: 0, crops: [] as number[][] },
    });
    const colours = ["#1b1b1b", "#e8dcc0", "#b8332a", "#2a8a52"];
    const draw = () => {
      // Pointed at the wall, with the board out of the picture: it is found beside the middle too. Or at the board.
      c.save();
      c.fillStyle = page.away ? "#e9e4da" : page.small ? "#00f" : "#5b4a3a";
      c.fillRect(0, 0, canvas.width, canvas.height);
      if (page.small && !page.away) {
        // The phone is far away. The wall further from the board is blue, for the stand-in model.
        c.fillStyle = "#5b4a3a";
        c.fillRect(650, 230, 620, 620);
        c.translate(960 * (1 - small), 540 * (1 - small));
        c.scale(small, small);
      }
      const middle = page.away ? 3000 : 960;
      // As the stand-in model sees it: the light is measured in the segments.
      c.translate(middle * (1 - oval), 0);
      c.scale(oval, 1);
      const ring = (r: number, inner: number, odd: string, even: string) => {
        for (let i = 0; i < 20; i++) {
          const from = ((i - 0.5) * Math.PI) / 10;
          c.beginPath();
          c.arc(middle, 540, r, from, from + Math.PI / 10);
          c.arc(middle, 540, inner, from + Math.PI / 10, from, true);
          c.fillStyle = i % 2 ? odd : even;
          c.fill();
        }
      };
      ring(500, 0, "#111", "#111");
      // As large as the stand-in model finds it.
      ring(407, 383, colours[2]!, colours[3]!);
      const dark = page.pale ? "#8c98a8" : colours[0]!;
      ring(383, 257, dark, colours[1]!);
      ring(257, 233, colours[2]!, colours[3]!);
      ring(233, 38, dark, colours[1]!);
      ring(38, 0, colours[3]!, colours[3]!);
      ring(15, 0, colours[2]!, colours[2]!);
      if (page.seesDart()) ring(15, 0, "#fff", "#fff");
      c.restore();
      // A live camera is never perfectly still.
      c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
      c.fillRect(500, 60, 40, 40);
      // A lamp that shines into the lens makes all of the picture pale. Not white: then the stand-in model finds nothing.
      if (page.lamp) {
        c.fillStyle = "rgb(130 130 130 / 80%)";
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
    };
    draw();
    setInterval(draw, 100);
    navigator.mediaDevices.getUserMedia = () => {
      page.cameras++;
      return Promise.resolve(canvas.captureStream(10));
    };
    // What the model really reads: what is drawn on the 640 x 640 pixels it gets.
    for (const type of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
      const proto = type.prototype as {
        canvas: { width: number; height: number };
        drawImage: (...args: unknown[]) => void;
      };
      const real = proto.drawImage;
      proto.drawImage = function (...args) {
        if (this.canvas.width === 640 && this.canvas.height === 640) page.crops.push(args.slice(1, 5) as number[]);
        real.apply(this, args);
      };
    }
  }, scene);
  const board = await ctx.newPage();
  await board.setViewportSize({ width: 640, height: 800 });
  const code = await apiRoom(board);
  await board.goto(`/r/${code}/scoreboard`);
  const camera = await ctx.newPage();
  const sent: { type: string; status?: string; op?: string; dart?: { segment: string } }[] = [];
  camera.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => sent.push(JSON.parse(String(payload)) as (typeof sent)[number])),
  );
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  return {
    ctx,
    camera,
    sent,
    start: async () => {
      await board.getByRole("button", { name: "or set one up here" }).click();
      await board.getByRole("radio", { name: game }).click();
      for (const [i, name] of names.entries()) await board.getByLabel(`Player ${i + 1} name`).fill(name);
      await board.getByRole("button", { name: "Start game" }).click();
      await expect(camera.getByTestId("camera-player")).toHaveText(`${names[0]} to throw`);
    },
    /** The phone gets knocked and points at the wall, or back at the board. */
    away: (on: boolean) => camera.evaluate((a) => void Object.assign(window, { away: a }), on),
  };
}

const freeze = (camera: Page) =>
  camera.getByTestId("camera-video").evaluate((v: HTMLVideoElement) => {
    v.play = () => new Promise(() => {});
    v.pause();
  });

/** Everything that has to stay where it is during a game. */
async function places(camera: Page) {
  const parts = {
    picture: camera.locator(".camera-picture"),
    name: camera.getByTestId("camera-player"),
    score: camera.locator(".k-score"),
    slots: camera.locator(".k-slots"),
    board: camera.locator("svg.k-board"),
    miss: camera.getByRole("button", { name: "Miss", exact: true }),
    out: camera.getByRole("button", { name: "Darts out" }),
  };
  const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const [name, part] of Object.entries(parts)) {
    const b = (await part.boundingBox())!;
    boxes[name] = { x: b.x, y: b.y, width: b.width, height: b.height };
  }
  // Its width follows the number.
  boxes.score!.width = 0;
  return boxes;
}

for (const [width, height, picture] of [
  [320, 568, 128],
  [360, 640, 144],
  [390, 664, 144],
  [390, 844, 176],
] as const) {
  test(`during a game everything fits a ${width}×${height} screen, and nothing moves`, async ({ browser }) => {
    const { ctx, camera, start, away } = await open(browser, {
      width,
      height,
      names: ["Maximiliana Oosterhuizen", "Bob"],
    });
    await start();
    const page = await camera.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ]);
    expect(page[0]).toBeLessThanOrEqual(width);
    expect(page[1]).toBeLessThanOrEqual(height);
    const before = await places(camera);
    for (const [name, b] of Object.entries(before)) {
      expect(b.y, name).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, name).toBeLessThanOrEqual(height);
      expect(b.x + b.width, name).toBeLessThanOrEqual(width);
    }
    expect(before.picture).toMatchObject({ width: picture, height: picture });
    expect(Math.min(before.board!.width, before.board!.height)).toBeGreaterThanOrEqual(219.5);
    expect(before.miss!.height).toBeGreaterThanOrEqual(47.5);
    await expect(camera.getByText("Camera settings", { exact: true })).toBeInViewport();

    // A dart, the board lost for longer than 5 seconds, and no connection.
    await camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect(camera.locator(".k-slot").first()).toContainText("Miss", { ignoreCase: true });
    expect(await places(camera), "after a dart").toEqual(before);
    await away(true);
    await expect(camera.getByTestId("detector-status")).toHaveText("Board not in view", { timeout: 15_000 });
    expect(await places(camera), "board lost").toEqual(before);
    await away(false);
    await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
    await ctx.setOffline(true);
    await expect(camera.getByTestId("phone-bar")).toContainText("Offline · scores are safe");
    await expect(camera.getByRole("button", { name: "Miss", exact: true })).toBeDisabled();
    expect(await places(camera), "offline").toEqual(before);
    await ctx.close();
  });
}

test("the picture shows the square the model starts from, and keeps its video when a game starts", async ({
  browser,
}) => {
  const { ctx, camera, start } = await open(browser, { width: 390, height: 664 });
  const video = camera.getByTestId("camera-video");
  /** The part of the camera's picture that is visible, in its own pixels. */
  const visible = async () => {
    const frame = (await camera.locator(".camera-picture").boundingBox())!;
    const v = (await video.boundingBox())!;
    const scale = v.width / 1920;
    return [(frame.x - v.x) / scale, (frame.y - v.y) / scale, frame.width / scale, frame.height / scale].map(
      Math.round,
    );
  };
  const first = await camera.evaluate(() => (window as unknown as { crops: number[][] }).crops[0]);
  expect(first).toEqual([420, 0, 1080, 1080]);
  const large = (await camera.locator(".camera-picture").boundingBox())!;
  // Not as wide as the page: "Camera settings" has to stay in view below it.
  expect(large.width).toBeCloseTo(344, 0);
  const near = (a: number[], b: number[]) => a.every((n, i) => Math.abs(n - b[i]!) <= 6);
  expect(near(await visible(), first!), String(await visible())).toBe(true);

  await video.evaluate((v) => void Object.assign(v, { same: true }));
  const played = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const before = await played();
  await start();
  expect((await camera.locator(".camera-picture").boundingBox())!.width).toBe(144);
  expect(near(await visible(), first!), String(await visible())).toBe(true);
  expect(await video.evaluate((v) => (v as unknown as { same?: boolean }).same)).toBe(true);
  await expect.poll(played).toBeGreaterThan(before + 1);
  await camera.setViewportSize({ width: 664, height: 390 });
  await expect.poll(played).toBeGreaterThan(before + 2);
  expect(await video.evaluate((v) => (v as unknown as { same?: boolean }).same)).toBe(true);
  // The camera was asked for once.
  expect(await camera.evaluate(() => (window as unknown as { cameras: number }).cameras)).toBe(1);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
  await ctx.close();
});

test("the lines lie on the board in the picture, large and small, and go when it can't be trusted", async ({
  browser,
}) => {
  const { ctx, camera, start, away } = await open(browser, { width: 390, height: 664, dart: true });
  const lines = camera.getByTestId("camera-lines");
  /** The outer ring and the bull of the drawn lines, against where the camera's board is on the page. */
  const off = async () => {
    const picture = (await camera.locator(".camera-picture").boundingBox())!;
    const ring = await lines
      .locator(".camera-lines__line")
      .first()
      .evaluate((p: SVGPathElement) => {
        const only = p.cloneNode() as SVGPathElement;
        only.setAttribute("d", p.getAttribute("d")!.split("M")[1]!.replace(/^/, "M"));
        p.after(only);
        const { x, y, width, height } = only.getBoundingClientRect();
        only.remove();
        return { x, y, width, height };
      });
    const px = picture.width / 1080;
    return Math.max(
      Math.abs(ring.width - 814 * px),
      Math.abs(ring.height - 814 * px),
      Math.abs(ring.x + ring.width / 2 - (picture.x + picture.width / 2)),
      Math.abs(ring.y + ring.height / 2 - (picture.y + picture.height / 2)),
    );
  };
  await expect(lines).toHaveAttribute("data-visible", "true");
  await expect(lines).toHaveAttribute("data-size", "large");
  expect(await off()).toBeLessThan(1.5);
  const label = (await lines.getByText("20").boundingBox())!;
  const picture = (await camera.locator(".camera-picture").boundingBox())!;
  expect(label.x + label.width / 2).toBeCloseTo(picture.x + picture.width / 2, -1);
  expect(label.y).toBeLessThan(picture.y + picture.height * 0.3);
  // Nothing of it is in the way or read out.
  await expect(lines).toHaveAttribute("aria-hidden", "true");
  await expect(lines).toHaveCSS("pointer-events", "none");

  await start();
  await expect(lines).toHaveAttribute("data-size", "small");
  expect(await off()).toBeLessThan(1.5);
  await expect(lines.getByText("20")).toHaveCount(0);
  // It saw the dart before there was a game. A new one counts, in the middle of the board.
  await camera.reload();
  await expect(camera.getByTestId("detector-status")).toHaveText("Counting darts", { timeout: 30_000 });
  await putDart(camera, true);
  await expect(camera.locator(".k-slot").first()).toContainText("DB");
  const ring = (await lines.locator(".camera-lines__dart circle").last().boundingBox())!;
  const small = (await camera.locator(".camera-picture").boundingBox())!;
  expect(Math.abs(ring.x + ring.width / 2 - small.x - small.width / 2)).toBeLessThan(1.5);
  expect(Math.abs(ring.y + ring.height / 2 - small.y - small.height / 2)).toBeLessThan(1.5);

  // Someone stands in front of the board: the lines go long before the status says so.
  await away(true);
  await expect(lines).toHaveAttribute("data-visible", "false", { timeout: 3000 });
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 1 });
  await away(false);
  await expect(lines).toHaveAttribute("data-visible", "true");
  await expect(lines.locator(".camera-lines__dart")).toHaveCount(1);
  // Still there on a phone that is turned.
  await camera.setViewportSize({ width: 664, height: 390 });
  expect(await off()).toBeLessThan(1.5);
  await ctx.setOffline(true);
  await expect(camera.getByTestId("phone-bar")).toContainText("Offline");
  await expect(lines).toHaveAttribute("data-visible", "true");
  await freeze(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 15_000 });
  await expect(lines).toHaveCount(0);
  await ctx.close();
});

for (const [where, breakIt] of [
  [
    "working out where the lines go",
    () => {
      // Only the smoothing uses it.
      Math.exp = () => {
        throw new Error("broken drawing");
      };
    },
  ],
  [
    "putting them on the page",
    () => {
      const real: (this: number, digits?: number) => string = Reflect.get(Number.prototype, "toFixed");
      Number.prototype.toFixed = function (this: number, digits?: number) {
        if (digits === 3) throw new Error("broken drawing");
        return real.call(this, digits);
      };
    },
  ],
] as const)
  test(`an error in ${where} doesn't stop scoring`, async ({ browser }) => {
    const { ctx, camera, start } = await open(browser, { width: 390, height: 664, dart: true });
    await start();
    await camera.addInitScript(breakIt);
    const reported = camera.waitForRequest((r) => r.url().endsWith("/api/client-errors"));
    await camera.reload();
    expect((await reported).postData()).toContain("broken drawing");
    await expect(camera.getByTestId("detector-status")).toHaveText("Counting darts", { timeout: 30_000 });
    await putDart(camera, true);
    await expect(camera.locator(".k-slot").first()).toContainText("DB");
    await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
    await camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect(camera.locator(".k-slot.is-now")).toContainText("3");
    await expect(camera.getByTestId("crashed")).toHaveCount(0);
    await ctx.close();
  });

test("the lines go and stay away when working them out starts to fail", async ({ browser }) => {
  const { ctx, camera } = await open(browser, { width: 390, height: 664 });
  const lines = camera.getByTestId("camera-lines");
  await expect(lines).toHaveAttribute("data-visible", "true");
  await camera.evaluate(() => {
    Math.exp = () => {
      throw new Error("broken drawing");
    };
  });
  await expect(lines).toHaveCount(0);
  const seen = await camera.evaluate(async () => {
    let count = 0;
    for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 20)))
      if (document.querySelector(".camera-lines")) count++;
    return count;
  });
  expect(seen).toBe(0);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD);
  await ctx.close();
});

test("an error in the hints leaves out only the hint", async ({ browser }) => {
  const { ctx, camera } = await open(browser, { width: 390, height: 664 });
  let broken = 0;
  await ctx.route("**/assets/*.js", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/\brestart\(\)\{/g, (start) => {
      broken++;
      return `${start}throw new Error("broken hint");`;
    });
    await route.fulfill({ response, body });
  });
  const reported = camera.waitForRequest((r) => r.url().endsWith("/api/client-errors"));
  await camera.reload();
  expect((await reported).postData()).toContain("broken hint");
  expect(broken).toBe(1);
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await expect(camera.getByText("The real 20 must be between the long lines", { exact: false })).toBeVisible();
  await expect(camera.getByTestId("camera-lines")).toHaveAttribute("data-visible", "true");
  await expect(camera.getByTestId("crashed")).toHaveCount(0);
  await ctx.close();
});

test("a board that is small in the picture gives a hint, only while waiting for a game", async ({ browser }) => {
  const { ctx, camera, start, away } = await open(browser, { width: 320, height: 568 });
  const hint = camera.getByTestId("camera-hint");
  const instruction = camera.getByText("The real 20 must be between the long lines", { exact: false });
  const points = camera.getByRole("list", { name: "How the phone stands" }).getByRole("listitem");
  await expect(points).toHaveText(["In view: good", "Distance: good", "Angle: good"], { timeout: 6000 });
  const row = await points.first().locator("..").boundingBox();
  const picture = await camera.locator(".camera-picture").boundingBox();
  await camera.waitForTimeout(2500);
  await expect(hint).toBeEmpty();
  await expect(instruction).toBeVisible();
  // Its text, also below the longest instruction: people have to see that there is more.
  const below = (await camera.getByText("Camera settings", { exact: true }).boundingBox())!;
  expect(below.y + below.height / 2 + 10).toBeLessThanOrEqual(568);
  await shot(camera, "stands-well-320x568");
  await camera.evaluate(() => void Object.assign(window, { small: true }));
  await expect(hint).toContainText("The board is small in the picture", { timeout: 6000 });
  await expect(instruction).toHaveCount(0);
  await expect(points).toHaveText(["In view: good", "Distance: can be better", "Angle: good"]);
  expect(await points.first().locator("..").boundingBox()).toEqual(row);
  expect(await camera.locator(".camera-picture").boundingBox()).toEqual(picture);
  await expect(camera.getByText("Camera settings", { exact: true })).toBeInViewport();
  await shot(camera, "hint-320x568");
  // The board is gone: one thing to say at a time.
  await away(true);
  await expect(camera.getByTestId("detector-status")).toHaveText("Board not in view", { timeout: 6000 });
  await expect(hint).toBeEmpty();
  await expect(points).toHaveCount(0);
  await away(false);
  await expect(points).toHaveCount(3, { timeout: 6000 });
  await start();
  await expect(hint).toHaveCount(0);
  await expect(points).toHaveCount(0);
  await ctx.close();
});

test("a tap on every treble and double picks that one on a 320 px screen", async ({ browser }) => {
  const { ctx, camera, sent, start } = await open(browser, { width: 320, height: 568, game: "Cricket" });
  await start();
  const numbers = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  // The middle of the drawn bands, in units of which the board is 400 wide.
  const bands = { T: 94, D: 157 } as const;
  const box = (await camera.locator("svg.k-board").boundingBox())!;
  const unit = Math.min(box.width, box.height) / 400;
  const expected: string[] = [];
  const thrown = () => {
    const byOp = new Map(sent.filter((m) => m.type === "throw").map((m) => [m.op, m.dart!.segment]));
    return [...byOp.values()];
  };
  const tap = async (segment: string, off = 0) => {
    const i = numbers.indexOf(Number(segment.slice(1)));
    const r = bands[segment[0] as "T" | "D"] * unit + off;
    const angle = (i * Math.PI) / 10;
    await camera.mouse.click(box.x + box.width / 2 + r * Math.sin(angle), box.y + box.height / 2 - r * Math.cos(angle));
    expected.push(segment);
    await expect.poll(() => thrown().length).toBe(expected.length);
    if (expected.length % 3 === 0) {
      await expect(camera.getByRole("button", { name: "Darts out" })).toHaveClass(/k-btn--primary/);
      await camera.getByRole("button", { name: "Darts out" }).click();
      await expect(camera.locator(".k-slot.is-now")).toContainText("1");
    }
  };
  for (const n of numbers) for (const band of ["T", "D"]) await tap(`${band}${n}`);
  // A thumb is less exact: 5 px towards the bull and away from it.
  for (const segment of ["T20", "D20", "T6", "D3"]) for (const off of [-5, 5]) await tap(segment, off);
  expect(thrown()).toEqual(expected);
  await ctx.close();
});

test("a lost board shows after 1 second while aiming and 5 seconds in a game, and the room hears it at once", async ({
  browser,
}) => {
  const { ctx, camera, sent, start, away } = await open(browser, { width: 390, height: 844 });
  const status = camera.getByTestId("detector-status");
  const told = () => sent.filter((m) => m.type === "camera.status").at(-1)?.status;
  const lost = async () => {
    const from = Date.now();
    await away(true);
    await expect.poll(told, { intervals: [50] }).toBe("no-board");
    const room = Date.now() - from;
    await expect(status).toHaveText("Board not in view", { timeout: 15_000 });
    return { room, page: Date.now() - from };
  };
  const aiming = await lost();
  expect(aiming.page).toBeGreaterThan(900);
  expect(aiming.page).toBeLessThan(3500);
  await expect(camera.getByText("Aim at the bull, with the whole board in view")).toBeVisible();
  await away(false);
  await expect(status).toHaveText(SEES_BOARD);
  await start();
  const playing = await lost();
  expect(playing.room).toBeLessThan(3000);
  expect(playing.page).toBeGreaterThan(4900);
  // The picture stays clear: people need it to aim.
  await expect(camera.locator(".camera-picture")).toHaveAttribute("data-dimmed", "false");
  await away(false);
  await expect(status).toHaveText(SEES_BOARD, { timeout: 2000 });

  // Someone walks past: nothing to see.
  await away(true);
  await expect.poll(told).toBe("no-board");
  await camera.waitForTimeout(1500);
  await expect(status).toHaveText(SEES_BOARD, { timeout: 1 });
  await away(false);
  await ctx.close();
});

test("the recording label stays in view with the settings closed, also in landscape", async ({ browser }) => {
  const { ctx, camera, start } = await open(browser, { width: 390, height: 664 });
  await start();
  await camera.getByText("Camera settings", { exact: true }).click();
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  await camera.getByText("Camera settings", { exact: true }).click();
  await camera.evaluate(() => scrollTo(0, 0));
  await expect(camera.getByTestId("log-recording")).toBeInViewport({ ratio: 1 });
  await shot(camera, "recording-390x664");
  for (const [width, height] of [
    [844, 390],
    [568, 320],
  ] as const) {
    await camera.setViewportSize({ width, height });
    await expect(camera.getByTestId("log-recording")).toBeInViewport({ ratio: 1 });
    for (const [name, b] of Object.entries(await places(camera))) {
      expect(b.y + b.height, `${name} at ${width}×${height}`).toBeLessThanOrEqual(height);
      expect(b.x + b.width, `${name} at ${width}×${height}`).toBeLessThanOrEqual(width);
    }
    const page = await camera.evaluate(() => document.documentElement.scrollWidth);
    expect(page).toBeLessThanOrEqual(width);
    await shot(camera, `playing-${width}x${height}`);
  }
  await ctx.close();
});

test("on a 320 px screen the label of a full log fits beside the settings, and the source menu is 48 px high", async ({
  browser,
}) => {
  const { ctx, camera, start } = await open(browser, { width: 320, height: 568 });
  // A piece's key holds its size, so a small one can stand in for a full log.
  await camera.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const r = indexedDB.open("knurl-camera-log-2", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("pieces");
        r.onerror = () => reject(new Error("IndexedDB failed"));
        r.onsuccess = () => {
          const tx = r.result.transaction("pieces", "readwrite");
          tx.objectStore("pieces").add("{}\n", [1, 19_990_000]);
          tx.oncomplete = () => {
            r.result.close();
            resolve();
          };
        };
      }),
  );
  await camera.reload();
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await start();
  const settings = camera.getByText("Camera settings", { exact: true });
  await settings.click();
  await camera.getByText("Camera log", { exact: true }).click();
  await camera.getByRole("button", { name: "Start recording" }).click();
  const label = camera.getByTestId("log-recording");
  await expect(label).toHaveText("Recording (full)");
  const text = await settings.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().right;
  });
  const box = (await label.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(text + 8);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.height).toBeLessThanOrEqual(32.5);
  const source = camera.getByLabel("Scoring source").and(camera.locator("select"));
  expect((await source.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await settings.evaluate((el) => el.scrollIntoView());
  await shot(camera, "settings-full-320x568");
  await ctx.close();
});

test("without permission for the camera the page says that it isn't scoring, and why", async ({ browser }) => {
  const { ctx, camera, start } = await open(browser, { width: 320, height: 568 });
  await camera.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await camera.reload();
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera unavailable");
  await expect(camera.locator(".camera-picture").getByRole("alert")).toHaveText("Not scoring. See Camera settings.");
  await camera.getByText("Camera settings", { exact: true }).click();
  await expect(camera.getByText("Camera unavailable: Permission denied")).toBeVisible();
  // Tapping still works.
  await start();
  await camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(camera.locator(".k-slot.is-now")).toContainText("2");
  await ctx.close();
});

test("has no accessibility problems while aiming, during a game, with the settings open and when paused", async ({
  browser,
}) => {
  const { ctx, camera, start } = await open(browser, { width: 390, height: 844 });
  const check = async (state: string) => {
    const { violations } = await new AxeBuilder({ page: camera })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
      state,
    ).toEqual([]);
  };
  await check("aiming");
  await start();
  await check("playing");
  await camera.getByText("Camera settings", { exact: true }).click();
  await check("settings");
  await freeze(camera);
  await expect(camera.getByTestId("detector-status")).toHaveText("Camera paused", { timeout: 15_000 });
  await check("paused");
  await ctx.close();
});

test("screenshots of every state", async ({ browser }) => {
  test.skip(!shotsDir, "only with SHOTS");
  for (const [width, height] of [
    [320, 568],
    [390, 664],
    [390, 844],
  ] as const) {
    const size = `${width}x${height}`;
    const { ctx, camera, start, away } = await open(browser, { width, height });
    const status = camera.getByTestId("detector-status");
    await shot(camera, `aiming-${size}`);
    await away(true);
    await expect(status).toHaveText("Board not in view", { timeout: 15_000 });
    await shot(camera, `aiming-lost-${size}`);
    await away(false);
    await expect(status).toHaveText(SEES_BOARD);
    await start();
    const box = (await camera.locator("svg.k-board").boundingBox())!;
    const unit = Math.min(box.width, box.height) / 400;
    await camera.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 94 * unit);
    await camera.mouse.click(
      box.x + box.width / 2 - 125 * unit * Math.sin(Math.PI / 10),
      box.y + box.height / 2 - 125 * unit * Math.cos(Math.PI / 10),
    );
    await expect(camera.locator(".k-slot.is-now")).toContainText("3");
    await shot(camera, `playing-${size}`);
    await away(true);
    await expect(status).toHaveText("Board not in view", { timeout: 15_000 });
    await shot(camera, `lost-${size}`);
    await away(false);
    await expect(status).toHaveText(SEES_BOARD);
    await freeze(camera);
    await expect(status).toHaveText("Camera paused", { timeout: 15_000 });
    await shot(camera, `paused-${size}`);
    await ctx.close();
  }
  const { ctx, camera } = await open(browser, { width: 844, height: 390 });
  await shot(camera, "aiming-844x390");
  await ctx.close();
});

test("a lamp that shines into the lens gives a tip, only while waiting for a game", async ({ browser }) => {
  const { ctx, camera, start } = await open(browser, { width: 320, height: 568 });
  const hint = camera.getByTestId("camera-hint");
  const instruction = camera.getByText("The real 20 must be between the long lines", { exact: false });
  const row = camera.getByRole("list", { name: "How the phone stands" });
  const points = row.getByRole("listitem");
  const notTheLamp = camera.getByRole("button", { name: "No, it's the board" });
  const lamp = (on: boolean) => camera.evaluate((l) => void Object.assign(window, { lamp: l }), on);
  const good = ["In view: good", "Distance: good", "Angle: good"];
  await expect(points).toHaveText(good, { timeout: 6000 });
  await expect(camera.getByText("Camera settings", { exact: true })).toBeInViewport();
  // Long enough for the light to be known as well: nothing is said about it.
  await camera.waitForTimeout(5000);
  await expect(points).toHaveText(good);
  // Neither about a board with blue and grey segments: the ring around them is still black.
  await camera.evaluate(() => void Object.assign(window, { pale: true }));
  await camera.waitForTimeout(6000);
  await expect(points).toHaveText(good);
  await camera.evaluate(() => void Object.assign(window, { pale: false }));
  const boxes = () => points.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  const picture = camera.locator(".camera-picture");
  const before = [await picture.boundingBox(), await row.boundingBox(), ...(await boxes())];
  await expect(notTheLamp).toHaveCount(0);
  await lamp(true);
  await expect(points).toHaveText([...good, "Light: can be better"], { timeout: 10_000 });
  await expect(hint).toHaveText(
    "The board looks pale. Does a lamp or the sun shine into the camera? Then it may miss darts.",
  );
  await expect(instruction).toHaveCount(0);
  // It comes after the others, and those stay where they are.
  const after = await boxes();
  expect([await picture.boundingBox(), await row.boundingBox(), ...after.slice(0, 3)]).toEqual(before);
  expect(after[3]!.top).toBe(after[0]!.top);
  expect(after[3]!.left - after[2]!.right).toBeCloseTo(16, 0);
  // The answer is on the first screen, and as wide as its text.
  await expect(notTheLamp).toBeInViewport({ ratio: 1 });
  const answer = (await notTheLamp.boundingBox())!;
  expect(answer.height).toBe(48);
  expect(answer.width).toBeLessThan(240);
  const { violations } = await new AxeBuilder({ page: camera }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await shot(camera, "lamp-320x568");
  // They fit on one line, also when all of them can be better.
  const room = (await row.boundingBox())!;
  const all = await row.evaluate((list) => {
    const names = [...list.children].map((li) => li.className);
    for (const li of list.children) li.className = "is-better";
    const seen = [...list.children].map((li) => li.getBoundingClientRect().toJSON() as DOMRect);
    [...list.children].forEach((li, i) => (li.className = names[i]!));
    return seen;
  });
  expect(new Set(all.map((b) => b.height)).size).toBe(1);
  expect(all.at(-1)!.right).toBeLessThanOrEqual(room.x + room.width);
  await lamp(false);
  await expect(points).toHaveText(good, { timeout: 10_000 });
  await expect(instruction).toBeVisible();
  await expect(notTheLamp).toHaveCount(0);
  await lamp(true);
  await expect(points).toHaveCount(4, { timeout: 10_000 });
  // Moving the phone goes first.
  await camera.evaluate(() => void Object.assign(window, { small: true }));
  await expect(hint).toContainText("The board is small in the picture", { timeout: 6000 });
  await expect(points).toHaveCount(4);
  await expect(notTheLamp).toHaveCount(0);
  // It never stops a game.
  await start();
  await expect(points).toHaveCount(0);
  await expect(hint).toHaveCount(0);
  await ctx.close();
});

test("somebody whose board is pale puts the tip about light away, until it is turned on again", async ({ browser }) => {
  const { ctx, camera } = await open(browser, { width: 320, height: 568 });
  const hint = camera.getByTestId("camera-hint");
  const instruction = camera.getByText("The real 20 must be between the long lines", { exact: false });
  const points = camera.getByRole("list", { name: "How the phone stands" }).getByRole("listitem");
  const no = camera.getByRole("button", { name: "No, it's the board" });
  const off = camera.getByText("The tip about light is off on this phone.");
  const again = camera.getByRole("button", { name: "Turn it on again" });
  const putAway = "Put away on this phone. You can turn it on again under Camera settings.";
  const settings = camera.getByText("Camera settings", { exact: true });
  const lamp = () => camera.evaluate(() => void Object.assign(window, { lamp: true }));
  await lamp();
  await expect(points).toHaveCount(4, { timeout: 12_000 });
  await expect(off).toHaveCount(0);
  await no.click();
  await expect(points).toHaveCount(3);
  await expect(no).toHaveCount(0);
  await expect(hint).toHaveText(putAway);
  await expect(hint).toBeFocused();
  await expect(instruction).toHaveCount(0);
  await shot(camera, "lamp-put-away-320x568");
  await camera.waitForTimeout(7000);
  await expect(hint).toHaveText(putAway);
  await expect(instruction).toBeVisible();
  await expect(hint).toBeEmpty();

  // It stays away: with the phone somewhere else, and after a reload.
  await camera.evaluate(() => void Object.assign(window, { small: true }));
  await expect(hint).toContainText("The board is small in the picture", { timeout: 6000 });
  await camera.evaluate(() => void Object.assign(window, { small: false }));
  await expect(instruction).toBeVisible({ timeout: 6000 });
  await camera.reload();
  await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
  await lamp();
  await camera.waitForTimeout(6000);
  await expect(points).toHaveText(["In view: good", "Distance: good", "Angle: good"]);

  await settings.click();
  await expect(off).toBeVisible();
  expect((await again.boundingBox())!.height).toBe(48);
  const { violations } = await new AxeBuilder({ page: camera }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await off.scrollIntoViewIfNeeded();
  await shot(camera, "lamp-settings-320x568");
  await again.click();
  await expect(off).toHaveCount(0);
  await expect(camera.locator("summary", { hasText: "Camera settings" })).toBeFocused();
  await expect(points).toHaveCount(4);
  // And once more: it says again what happened.
  await no.click();
  await expect(hint).toHaveText(putAway);
  await expect(off).toHaveCount(1);
  await ctx.close();
});

test("a steep angle and a lamp both show, and the phone goes first", async ({ browser }) => {
  const { ctx, camera } = await open(browser, { width: 320, height: 568, oval: 0.62 });
  const points = camera.getByRole("list", { name: "How the phone stands" }).getByRole("listitem");
  await camera.evaluate(() => void Object.assign(window, { lamp: true }));
  await expect(points).toHaveText(["In view: good", "Distance: good", "Angle: can be better", "Light: can be better"], {
    timeout: 12_000,
  });
  await expect(camera.getByTestId("camera-hint")).toContainText("The phone sees the board at a steep angle");
  await shot(camera, "lamp-and-angle-320x568");
  await ctx.close();
});

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [568, 320],
  [844, 390],
] as const)
  test(`says of each point how the phone stands: ${width}×${height}`, async ({ browser }) => {
    const { ctx, camera } = await open(browser, { width, height, oval: 0.62 });
    const row = camera.getByRole("list", { name: "How the phone stands" });
    const points = row.getByRole("listitem");
    const hint = camera.getByTestId("camera-hint");
    const settles = async (distance: string, says: string) => {
      await expect(points).toHaveText(["In view: good", `Distance: ${distance}`, "Angle: can be better"], {
        timeout: 8000,
      });
      await expect(hint).toContainText(says);
      // All on one line, and inside the page.
      const boxes = await points.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
      expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
      expect(boxes.at(-1)!.right).toBeLessThanOrEqual(width);
      // Not spread over the page.
      for (const [i, b] of boxes.slice(1).entries()) expect(b.left - boxes[i]!.right).toBeCloseTo(16, 0);
      expect(await camera.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const { violations } = await new AxeBuilder({ page: camera }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    };
    await settles("good", "The phone sees the board at a steep angle");
    await shot(camera, `stands-1-${width}x${height}`);
    const before = await row.boundingBox();
    await camera.evaluate(() => void Object.assign(window, { small: true }));
    await settles("can be better", "The board is small in the picture");
    expect(await row.boundingBox()).toEqual(before);
    await shot(camera, `stands-2-${width}x${height}`);
    await ctx.close();
  });
