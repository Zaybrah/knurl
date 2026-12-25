/** A phone's camera on the TV, with the real pages on both sides. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { phone } from "./camera-phone";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 4;
let server: ReturnType<typeof spawn>;
test.beforeAll(async () => {
  server = spawn(process.execPath, ["../server/dist/main.js"], {
    env: {
      ...process.env,
      ...{ PORT: String(PORT), HOST: "127.0.0.1", DATABASE_PATH: ":memory:", PUBLIC_DIR: "dist", LOG_LEVEL: "warn" },
      ...{ CAMERA_ON_TV: "true", ROOMS_PER_MINUTE: "1000" },
    },
    stdio: "ignore",
  });
  const isUp = () =>
    fetch(`http://127.0.0.1:${PORT}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(isUp, { timeout: 10_000 }).toBe(true);
});
test.afterAll(() => void server.kill());
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tv-camera-${name}.png` });
};
const NAMES = ["Bartholomeus van den Ber", "Maximiliaan van der Berg", "Theodora van Oosterwijk", "Bob", "Cas", "Dee"];

/** A phone that shows its camera, and the TV of its room. */
async function start(browser: Browser) {
  const p = await phone(browser, { chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.camera.getByText("Camera settings").click();
  await p.camera.getByRole("switch", { name: "Show on the TV" }).click();
  /** Someone else in the room starts games. */
  const other = await p.ctx.newPage();
  await other.goto("/privacy");
  const join = () =>
    other.evaluate(async (room) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "remote" }));
      Object.assign(window, { ws });
    }, p.code);
  await join();
  const say = (m: object) =>
    other.evaluate((text) => (window as unknown as { ws: WebSocket }).ws.send(text), JSON.stringify(m));
  const view = p.tv.getByTestId("tv-camera");
  /** The window in units of the canvas, what it covers and what is off the screen. */
  const look = () =>
    view.evaluate((w) => {
      const u = innerWidth / 1920;
      const box = w.getBoundingClientRect();
      const texts = [...document.querySelectorAll(".tv-stage *, .tv-cricket *, .tv-cricket-all *")].filter(
        (e) => e.childElementCount === 0 && e.textContent !== "" && !w.contains(e),
      );
      const over = (a: DOMRect) =>
        a.right > box.left + 1 && a.left < box.right - 1 && a.bottom > box.top + 1 && a.top < box.bottom - 1;
      // The cells of the marks take the whole width; what counts is where the mark in it is.
      const place = (e: Element) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        return range.getBoundingClientRect();
      };
      const covered = texts.filter((e) => over(place(e))).map((e) => e.textContent);
      const off = texts.filter((e) => e.getBoundingClientRect().bottom > innerHeight).map((e) => e.textContent);
      return {
        ...{ size: Math.round(box.width / u), high: Math.round(box.height / u), covered, off },
        shows: (w as HTMLElement).dataset.shows,
        inside: box.right <= innerWidth - 72 * u + 1 && box.bottom <= innerHeight - 40 * u && box.top >= 104 * u,
      };
    });
  /** On every size of TV: nothing is covered or off the screen. */
  const fits = async (name: string, size: number) => {
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [1024, 576],
    ] as const) {
      await p.tv.setViewportSize({ width, height });
      const found = await look();
      expect
        .soft(found, `${name} at ${width}`)
        .toEqual({ size, high: size, covered: [], off: [], shows: "picture", inside: true });
      if (width === 1280) await shot(p.tv, name);
    }
  };
  return {
    ...{ ...p, say, view, fits, join },
    /** Nobody has a remote any more. */
    leave: () => other.evaluate(() => (window as unknown as { ws: WebSocket }).ws.close()),
    sign: p.camera.getByTestId("on-tv-sign"),
    line2: p.camera.getByTestId("on-tv-line"),
    shows: (what: string) => expect(view).toHaveAttribute("data-shows", what, { timeout: 25_000 }),
    /** Pictures shown so far. */
    pictures: () =>
      view.locator("video").evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames),
    game: (config: object) => say({ type: "game.start", config }),
  };
}
const x01 = (players: number, more: object = {}) => ({
  ...{ kind: "x01", players: NAMES.slice(0, players), startScore: 501 },
  ...more,
});

test("the TV shows the board beside the score in every game that has room for it", async ({ browser }) => {
  test.setTimeout(240_000);
  const p = await start(browser);
  // Not in the lobby.
  await expect(p.view).toHaveCount(0);
  for (const [name, config, size] of [
    ["x01-1", x01(1), 504],
    ["x01-2", x01(2, { legs: 3 }), 504],
    ["x01-3", x01(3, { legs: 3 }), 504],
    ["x01-4", x01(4, { legs: 3 }), 456],
    ["cricket-1", { kind: "cricket", players: NAMES.slice(0, 1) }, 640],
    ["cricket-2", { kind: "cricket", players: NAMES.slice(0, 2), legs: 3 }, 480],
    ["clock-3", { kind: "clock", players: NAMES.slice(0, 3) }, 504],
  ] as const) {
    await p.game(config);
    await expect(p.tv.getByTestId("game-label")).toContainText(
      config.kind === "x01" ? "501" : config.kind === "cricket" ? "Cricket" : "clock",
    );
    await p.shows("picture");
    await expect(p.sign).toHaveText("On TV");
    for (const segment of ["T20", "S19", "D20"]) await p.say({ type: "throw", dart: { segment } });
    if (config.players.length > 1) {
      await p.say({ type: "takeout" });
      for (const segment of ["T17", "S16", "SB"]) await p.say({ type: "throw", dart: { segment } });
    }
    await p.tv.waitForTimeout(900);
    await p.fits(name, size);
    if (name === "x01-3") {
      const { violations } = await new AxeBuilder({ page: p.tv }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    }
  }
  for (const config of [x01(5), { kind: "cricket", players: NAMES.slice(0, 3) }]) {
    await p.game(config);
    await expect(p.line2).toHaveText("The TV has no room for it in this game.", { timeout: 20_000 });
    await p.shows("nothing");
  }
  await p.ctx.close();
});

test("the window covers nothing in any game, also with the longest texts and the question about the darts", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const p = await start(browser);
  // The phone asks it when the test says so, and tells that at once.
  await p.camera.evaluate(() => {
    const send = Object.getOwnPropertyDescriptor(WebSocket.prototype, "send")!.value as (m: unknown) => void;
    let asks = false;
    let last: (() => void) | undefined;
    WebSocket.prototype.send = function (this: WebSocket, m: unknown) {
      if (!String(m).includes('"camera.status"')) return send.call(this, m);
      const status = JSON.parse(String(m)) as object;
      last = () => send.call(this, JSON.stringify({ ...status, ...(asks && { asksDartsOut: true }) }));
      last();
    };
    Object.assign(window, {
      ask: (on: boolean) => {
        asks = on;
        last?.();
      },
    });
  });
  const asks = (on: boolean) =>
    p.camera.evaluate((on) => (window as unknown as { ask: (on: boolean) => void }).ask(on), on);
  /** The server takes ten messages a second. */
  const play = async (...segments: string[]) => {
    for (const segment of segments) {
      await p.say(segment === "out" ? { type: "takeout" } : { type: "throw", dart: { segment } });
      await p.tv.waitForTimeout(110);
    }
  };
  /** Everyone has the same darts. */
  const all = async (players: number, visits: string[][]) => {
    for (const visit of visits) for (let i = 0; i < players; i++) await play(...visit, "out");
  };
  const upToBull = Array.from({ length: 7 }, (_, v) =>
    [1, 2, 3].map((d) => 3 * v + d).map((n) => (n > 20 ? "MISS" : `T${n}`)),
  );
  const clock = (n: number) => ({ kind: "clock", mode: "trebles", players: NAMES.slice(0, n), legs: 3 });
  const four = NAMES.slice(0, 4);
  const LABELS: Record<string, string> = {
    ...{ x01: "170", clock: "clock", bobs27: "Bob's 27", checkout: "heckout", cricket: "Cricket" },
  };
  for (const [name, size, config, before] of [
    ["long-x01-1", 504, x01(1, { startScore: 170, legs: 3 }), null],
    ["long-x01-2", 504, x01(2, { startScore: 170, legs: 3 }), null],
    ["long-x01-3", 504, x01(3, { startScore: 170, legs: 3 }), null],
    ["long-x01-4", 456, x01(4, { startScore: 170, legs: 3 }), null],
    ["long-clock-3", 504, clock(3), () => all(3, upToBull)],
    ["long-clock-4", 456, clock(4), () => all(4, upToBull)],
    [
      ...(["long-bobs27-4", 456, { kind: "bobs27", players: four }] as const),
      () =>
        all(
          4,
          Array.from({ length: 20 }, (_, i) => [`D${i + 1}`]),
        ),
    ],
    [
      "long-checkout-4",
      456,
      { kind: "checkout", players: four, range: "high", seed: 9 },
      () => all(4, [["MISS"], ["MISS"]]),
    ],
    [
      ...(["long-cricket-1", 640, { kind: "cricket", players: NAMES.slice(0, 1), legs: 3 }] as const),
      () =>
        all(
          1,
          Array.from({ length: 4 }, () => ["T20", "T20", "T20"]),
        ),
    ],
    [
      ...(["long-cricket-2", 480, { kind: "cricket", players: NAMES.slice(0, 2), legs: 5 }] as const),
      () =>
        all(
          2,
          Array.from({ length: 4 }, () => ["T20", "T19", "T18"]),
        ),
    ],
  ] as const) {
    await p.tv.waitForTimeout(1000);
    await p.game(config);
    await expect(p.tv.getByTestId("game-label")).toContainText(LABELS[config.kind]!);
    await p.tv.waitForTimeout(500);
    await before?.();
    await play("T1");
    await p.shows("picture");
    await p.tv.waitForTimeout(900);
    if (config.kind === "clock") {
      const rows = p.tv.locator(".tv-compact");
      await expect.soft(rows.last()).toContainText("20 of 21 hit");
      await expect.soft(rows.last().locator(".k-score")).toHaveText("DB");
      await expect(p.tv.locator(".tv-thrower")).toContainText("Double bull, 20 of 21 hit");
    }
    if (config.kind === "bobs27") await expect(p.tv.locator(".tv-compact").last()).toContainText("Next: Double bull");
    await p.fits(name, size);
    await asks(true);
    // Without a remote it is the longest.
    await p.leave();
    await expect(p.tv.getByText("Darts out? Press it on the phone")).toBeVisible({ timeout: 20_000 });
    await p.fits(`${name}-asks`, size);
    await asks(false);
    await p.join();
  }
  await p.ctx.close();
});

test("never shows an old picture, says why it is gone, and the score goes on", async ({ browser }) => {
  test.setTimeout(240_000);
  const p = await start(browser);
  await p.game(x01(2, { legs: 2, startScore: 60, outMode: "straight" }));
  await p.shows("picture");
  await expect(p.view.getByText("Live")).toBeVisible();
  // The statistics made way.
  await expect(p.tv.locator(".tv-leg-stats")).toHaveCount(0);

  await p.see(false);
  await expect(p.view).toHaveText("Board not in view", { timeout: 15_000 });
  await shot(p.tv, "no-board");
  expect(await p.view.locator("video").evaluate((v) => getComputedStyle(v).opacity)).toBe("0");
  await p.see(true);
  await p.shows("picture");

  // The phone is gone without a word: the picture stands still for two seconds at most.
  await p.camera.evaluate(() => {
    const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "drawImage")!.value as (
      ...args: unknown[]
    ) => void;
    const page = Object.assign(window as unknown as { still: boolean }, { still: true });
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (this.canvas.width !== 720 || !page.still) draw.apply(this, args);
    };
  });
  await expect(p.view).toHaveText("Camera picture lost. Trying again…", { timeout: 5000 });
  await expect(p.line2).toHaveText("The picture dropped out. Trying again…");
  // It sends again before the TV has seen enough of it.
  await expect(p.sign).toHaveText("On TV");
  await expect(p.line2).toHaveText("The picture dropped out. Trying again…");
  await p.say({ type: "throw", dart: { segment: "S20" } });
  await expect(p.tv.getByTestId("score-0")).toHaveText("40");
  await p.camera.evaluate(() => Object.assign(window, { still: false }));
  await p.shows("picture");
  await expect(p.line2).toHaveText("On the TV now.");

  // A won leg has the whole screen, and the next one has the window back.
  await p.say({ type: "throw", dart: { segment: "D20" } });
  await expect(p.tv.getByText("Leg 1 won", { exact: false }).first()).toBeVisible();
  await p.shows("nothing");
  await expect(p.sign).toHaveText("On TV during games");
  await p.say({ type: "takeout" });
  await p.shows("picture");

  // Off is off, at once, and the statistics are back.
  await p.camera.getByRole("switch", { name: "Show on the TV" }).click();
  await p.shows("nothing");
  await expect(p.tv.locator(".tv-leg-stats")).toBeVisible();
  await p.ctx.close();
});

test("says on both sides when they are connected and no picture comes, and trying again helps", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser);
  // A browser that connects, and shows nothing.
  await p.tv.evaluate(() => {
    const real = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth")!;
    Object.assign(window, { heal: () => Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", real) });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 0 });
  });
  await p.game(x01(2));
  await expect(p.sign).toHaveText("On TV", { timeout: 20_000 });
  await expect(p.view).toHaveText(
    "No picture from the camera. Reload this page, or try another browser, such as Chrome or Edge.",
    { timeout: 20_000 },
  );
  await expect(p.line2).toHaveText(
    "Connected, but the TV shows no picture. Reload the page on the TV, or try another browser there, such as Chrome or Edge.",
  );
  await expect(p.sign).toHaveText("Not on TV");
  await shot(p.tv, "no-picture");
  await p.camera.getByRole("button", { name: "Try again" }).scrollIntoViewIfNeeded();
  await shot(p.camera, "no-picture-phone");
  await p.tv.evaluate(() => (window as unknown as { heal: () => void }).heal());
  await p.camera.getByRole("button", { name: "Try again" }).click();
  await p.shows("picture");
  await expect(p.line2).toHaveText("On the TV now.");
  await p.ctx.close();
});

test("a second screen takes over when the first one closes, and one that can't show it changes nothing", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const p = await start(browser);
  const old = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await old.addInitScript(() => void Object.assign(window, { RTCPeerConnection: undefined }));
  const oldTv = await old.newPage();
  await oldTv.goto(`/r/${p.code}/scoreboard`);
  const second = await p.ctx.newPage();
  await second.setViewportSize({ width: 1280, height: 720 });
  await second.goto(`/r/${p.code}/scoreboard`);
  await p.game(x01(2));
  await p.shows("picture");
  await expect(p.line2).toHaveText("On one screen now. To use another, close Knurl on that screen first.");
  await expect(second.getByTestId("tv-camera")).toHaveAttribute("data-shows", "nothing");
  await expect(second.locator(".tv-leg-stats")).toBeVisible();
  await p.tv.close();
  await expect(second.getByTestId("tv-camera")).toHaveAttribute("data-shows", "picture", { timeout: 25_000 });
  await expect(oldTv.locator(".tv-leg-stats")).toBeVisible();
  await second.close();
  await expect(p.line2).toHaveText("This TV can't show live video.", { timeout: 25_000 });
  await expect(oldTv.getByTestId("tv-camera")).toHaveAttribute("data-shows", "nothing");
  await old.close();
  await p.ctx.close();
});
