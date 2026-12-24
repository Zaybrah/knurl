/** Whether darts count now, and if not, what to do: the camera page and the TV's lobby. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Browser, type Page } from "@playwright/test";
import { dartsInScene, putDart } from "./drawn-dart";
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
  { viewport = SIZES["390x844"], model = true, dart = true, secure = true, allowed = true, chose = "" } = {},
) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, permissions: ["camera"] });
  const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true }));
  let downloads = 0;
  if (model)
    await ctx.route(`**/models/${manifest.file}`, (route) => {
      if (route.request().method() !== "HEAD") downloads++;
      return route.fulfill({ status: 200, contentType: "application/octet-stream", body });
    });
  await dartsInScene(ctx, dart);
  await ctx.addInitScript(
    ([source, https, mayUse]) => {
      if (source && !localStorage.getItem("knurl.cameraSource")) localStorage.setItem("knurl.cameraSource", source);
      if (!https) Object.defineProperty(window, "isSecureContext", { value: false });
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [1920, 1080];
      const c = canvas.getContext("2d")!;
      const page = Object.assign(window as unknown as { seesDart: () => boolean }, { away: false, cameras: 0 });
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
          disc(20, page.seesDart() ? "#fff" : "#111");
        }
        c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
        c.fillRect(500 + 200 * Math.random(), 60, 40, 40);
      }, 100);
      navigator.mediaDevices.getUserMedia = () => {
        page.cameras++;
        if (!mayUse) return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
        return Promise.resolve(canvas.captureStream(10));
      };
    },
    [chose, secure, allowed] as const,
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
    line: camera.getByTestId("counting-line"),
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
    // Tapping is what works for sure, so that comes first.
    const answers = p.camera.locator(".who-counts").getByRole("button");
    await expect(answers).toHaveText(["Tap in the darts myself", "Try the camera"]);
    await expect(answers.first()).toHaveClass(/k-btn--primary/);
    await expect(answers.last()).not.toHaveClass(/k-btn--primary/);
    await expect(answers.last()).toHaveAccessibleDescription(
      /it's experimental.*more than half of them wrong, so check every dart/,
    );
    expect(await p.camera.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height);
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
    if (viewport.height > 740) await expect(p.panel).toContainText("Tap each dart on the board below.");
    // One row on a small phone, so that everything fits. The title can take two lines.
    else {
      expect((await p.panel.boundingBox())!.height).toBeLessThanOrEqual(66);
      expect(await p.camera.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height);
      await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeInViewport({ ratio: 1 });
    }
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
    await expect(p.camera.getByText("Experimental: check every dart.")).toBeVisible();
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

test("says it when it can't find out whether there is a camera model, and asks once it can", async ({ browser }) => {
  const p = await phone(browser);
  const model = `**/models/${manifest.file}`;
  await p.ctx.unroute(model);
  await p.ctx.route(model, (route) => route.abort());
  await p.camera.reload();
  await expect(p.panel.getByRole("heading")).toHaveText("The camera isn't counting");
  await expect(p.panel.getByRole("paragraph")).toHaveText(
    "Couldn't check for the camera model. Reload the page to try again.",
  );
  await expect(p.panel.getByRole("button")).toHaveCount(0);
  await shot(p.camera, "unchecked-390x844");

  // An answer that takes long: people can tap meanwhile.
  await p.ctx.unroute(model);
  await p.ctx.route(model, async (route) => {
    await new Promise((r) => setTimeout(r, 9000));
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body: "" }).catch(() => {});
  });
  const from = Date.now();
  await p.camera.reload();
  await expect(p.panel).toBeVisible({ timeout: 8000 });
  expect(Date.now() - from).toBeGreaterThan(4500);
  await expect(p.question).toBeVisible({ timeout: 8000 });
  await p.ctx.close();
});

for (const [size, viewport] of Object.entries(SIZES))
  test(`a camera that starts during a game counts after it has seen an empty board: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, dart: false, chose: "manual" });
    await p.start();
    await expect(p.panel).toBeVisible();
    // Two darts, tapped in. They are still in the board.
    const board = (await p.camera.locator("svg.k-board").boundingBox())!;
    const tap = (up: number) =>
      p.camera.mouse.click(
        board.x + board.width / 2,
        board.y + board.height / 2 - up * (Math.min(board.width, board.height) / 400),
      );
    await tap(94);
    await tap(130);
    const score = p.tv.getByTestId("score-0");
    await expect(score).toHaveText("421");
    await putDart(p.camera, true);
    await letCameraCount(p.camera);
    const place = async () => {
      const side = await p.camera.locator(".camera-side").evaluate((el) => {
        const [now, name] = [el.querySelector(".camera-now")!, el.querySelector(".camera-name")!].map((e) =>
          e.getBoundingClientRect(),
        ) as [DOMRect, DOMRect];
        const picture = document.querySelector(".camera-picture")!.getBoundingClientRect();
        return {
          free: name.top - now.bottom,
          below: el.lastElementChild!.getBoundingClientRect().bottom - picture.bottom,
          name: name.top,
        };
      });
      expect(side.free, "between the line and the name").toBeGreaterThanOrEqual(0);
      expect(side.below, "below the picture").toBeLessThanOrEqual(0.5);
      return side.name;
    };
    await expect(p.status).toHaveText("Starting");
    await expect(p.line).toHaveText("Darts don't count yet.");
    const name = await place();
    await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
    await expect(p.line).toHaveText("The camera counts the next one.");
    expect(await place()).toBe(name);
    await noProblems(p.camera, "tap this turn");
    await shot(p.camera, `tap-turn-${size}`);
    await p.camera.waitForTimeout(2500);
    await expect(score).toHaveText("421");

    // When they come out, the turn is over, though nobody tapped the third dart. What comes next counts.
    await putDart(p.camera, false);
    const player = p.camera.getByTestId("camera-player");
    await expect(player).toHaveText("Player 2 to throw");
    await expect(p.status).toHaveText("Counting darts");
    await expect(p.line).toBeEmpty();
    expect(await place()).toBe(name);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-1")).toHaveText("451");
    await expect(player).toHaveText("Player 2 to throw");
    await shot(p.camera, `counting-${size}`);

    // After a reload in the middle of a turn, someone taps the other two darts.
    const reload = async (says: string) => {
      await p.camera.reload();
      await expect(p.status).toHaveText(says, { timeout: 30_000 });
    };
    const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
    await reload("Tap this turn");
    await expect(p.tv.getByTestId("score-1")).toHaveText("451");
    await miss.click();
    await miss.click();
    await expect(p.status).toHaveText("Take the darts out");
    await expect(p.line).toHaveText("Then the camera counts.");
    expect(await place()).toBe(name);
    await shot(p.camera, `take-out-${size}`);
    await putDart(p.camera, false);
    await expect(player).toHaveText("Player 1 to throw");
    await expect(p.status).toHaveText("Counting darts");
    await putDart(p.camera, true);
    await expect(score).toHaveText("371");

    // Someone presses Darts out first, before the reload or after it: then no turn is skipped.
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await expect(player).toHaveText("Player 2 to throw");
    await reload("Take old darts out");
    await expect(p.line).toHaveText("Tap new ones below.");
    expect(await place()).toBe(name);
    await shot(p.camera, `old-darts-${size}`);
    await putDart(p.camera, false);
    await expect(p.status).toHaveText("Counting darts");
    await expect(player).toHaveText("Player 2 to throw");
    await expect(p.tv.getByText("Dart 1 of 3")).toBeVisible();
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-1")).toHaveText("401");
    await reload("Tap this turn");
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await expect(player).toHaveText("Player 1 to throw");
    // Now the camera knows that what it sees is old: new darts count, and this one doesn't.
    await expect(p.status).toHaveText("Counting darts");
    await p.camera.waitForTimeout(1000);
    await putDart(p.camera, false);
    // A new dart in the same place counts once the board was empty for 2 seconds.
    await p.camera.waitForTimeout(3000);
    await expect(score).toHaveText("371");
    await expect(player).toHaveText("Player 1 to throw");
    await putDart(p.camera, true);
    await expect(score).toHaveText("321");
    await p.ctx.close();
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
  await expect(devices.filter({ hasText: "Doesn't count darts by itself" })).toHaveCount(1);
  await expect(p.tv.getByText("Ready")).toHaveCount(0);
  await noProblems(p.tv, "lobby");
  await shot(p.tv, "lobby-1280");
  await p.start();
  await expect(top).toHaveText("2 cameras");
  await p.camera.close();
  await expect(top).toHaveText("Camera: not counting");
  await shot(p.tv, "tv-tapping-1280");
  await other.close();
  await p.ctx.close();
});

test("the TV says what is wrong with a camera, and leaves out what lasts only a moment", async ({ browser }) => {
  const p = await phone(browser, { chose: "model", allowed: false });
  const line = (text: string) => p.tv.locator(".tv-device").filter({ hasText: text });
  // From a real page: it isn't allowed to use its camera.
  await expect(line("Not working. Check the phone.")).toHaveCount(1);
  await p.camera.close();
  await expect(line("Not working. Check the phone.")).toHaveCount(0);

  await p.tv.evaluate(async (room) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera" }));
    Object.assign(window, {
      say: (status: string, pictures: boolean) =>
        ws.send(JSON.stringify({ type: "camera.status", status, view: "k1", ...(pictures && { pictures }) })),
    });
  }, p.code);
  const say = (status: string, pictures = false) =>
    p.tv.evaluate(([s, on]) => (window as unknown as { say: (s: string, on: boolean) => void }).say(s, on), [
      status,
      pictures,
    ] as const);
  // It hasn't said what it does yet, or nobody has chosen.
  await expect(line("Doesn't count darts by itself")).toHaveCount(1);
  await say("starting");
  await expect(line("Getting ready")).toHaveCount(1);
  await say("watching");
  const watching = line("Counts darts once a game starts");
  await expect(watching).toHaveCount(1);
  // Someone walks past.
  await say("no-board");
  await p.tv.waitForTimeout(3000);
  await expect(watching).toHaveCount(1);
  await say("watching");
  await p.tv.waitForTimeout(3000);
  await expect(watching).toHaveCount(1);
  await say("no-board");
  await p.tv.waitForTimeout(3000);
  await expect(watching).toHaveCount(1);
  await expect(line("Can't see the board")).toHaveCount(1, { timeout: 4000 });
  await expect(line("Can't see the board").locator(".ink")).toHaveCount(1);
  await noProblems(p.tv, "lobby, a camera that can't see the board");
  await shot(p.tv, "lobby-lost-1280");
  await say("watching");
  await expect(watching).toHaveCount(1);
  await say("no-board", true);
  await expect(line("Saves pictures of the board. You can get in them.")).toHaveCount(1);
  await p.ctx.close();
});
