/** Whether darts count now, and if not, what to do: the camera page and the TV's lobby. SHOTS=<folder> */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test } from "@playwright/test";
import { TURNS_WRONG } from "../src/howGood";
import { noProblems, phone, shot, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen, letCameraCount } from "./helpers";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const NO_GAME = "Darts don't count yet. Start a game on the TV or a remote.";

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`asks once who counts the darts, and starts nothing before that: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, dart: false });
    await expect(p.question).toBeVisible();
    // Tapping is what works for sure, so that comes first.
    const answers = p.camera.locator(".who-counts").getByRole("button");
    await expect(answers).toHaveText(["Tap in the darts myself", "Try the camera"]);
    await expect(answers.first()).toHaveClass(/k-btn--primary/);
    await expect(answers.last()).not.toHaveClass(/k-btn--primary/);
    await expect(answers.last()).toHaveAccessibleDescription(
      new RegExp(`it's experimental.*a mistake in ${TURNS_WRONG}\\..*so check every turn`),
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
    // The game has reached the phone: only then is the panel small.
    await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeVisible();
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
    // In a new turn: with a dart in the score and an empty board it would leave the rest to people.
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await expect(p.tv.getByText("Dart 1 of 3")).toBeVisible();
    await letCameraCount(p.camera);
    await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
    await p.ctx.close();
  });

  test(`says that darts don't count without a game, also when it sees one: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await expect(p.counts).toHaveText(NO_GAME);
    await expect(p.camera.getByText("The real 20 must be between the long lines", { exact: false })).toBeVisible();
    await expect(p.camera.getByText("Experimental: check every turn.")).toBeVisible();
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

const LIGHT_SIDE = "Does the light come from one side? Put the phone on that side.";
for (const [size, viewport] of Object.entries({ ...SIZES, "360x640": { width: 360, height: 640 } }))
  test(`says on which side the phone goes, only while it is being placed: ${size}`, async ({ browser }) => {
    test.setTimeout(90_000);
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    const side = p.camera.getByText(LIGHT_SIDE);
    const reminder = p.camera.getByText("Experimental: check every turn.");
    const settings = p.camera.getByText("Camera settings", { exact: true });
    /** The top of the line. The instruction comes below it, and the settings are still in view. */
    const isAbove = async (instruction: string) => {
      const [line, below] = [await side.boundingBox(), await p.camera.getByText(instruction).boundingBox()];
      expect(line!.y + line!.height).toBeLessThanOrEqual(below!.y);
      await expect(settings).toBeInViewport({ ratio: 1 });
      return line!.y;
    };
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await expect(side).toHaveCount(0);
    await expect(reminder).toBeVisible();

    await p.see(false);
    await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
    await expect(side).toBeVisible();
    await expect(reminder).toHaveCount(0);
    const lost = await isAbove("Aim at the bull, with the whole board in view.");
    await noProblems(p.camera, "being placed");
    await shot(p.camera, `light-side-${size}`);

    // As it starts. The phone may have kept the model.
    let goes = () => {};
    const held = new Promise<void>((resolve) => (goes = resolve));
    await p.camera.evaluate(async () => {
      for (const name of await caches.keys()) await caches.delete(name);
    });
    await p.ctx.route("**/models/*.onnx", async (route) => {
      if (route.request().method() !== "HEAD") await held;
      await route.fallback();
    });
    await p.camera.reload();
    await expect(p.status).toHaveText("Starting");
    // In the same place, so that it doesn't jump.
    expect(await isAbove("Getting the camera ready.")).toBeCloseTo(lost, 0);
    await expect(reminder).toHaveCount(0);
    await shot(p.camera, `light-side-starting-${size}`);
    goes();
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await expect(side).toHaveCount(0);

    await p.start();
    await p.see(false);
    await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
    await expect(side).toHaveCount(0);
    await p.ctx.close();
  });

test("doesn't talk about the light while it checks the 20: the phone is aimed already", async ({ browser }) => {
  const p = await phone(browser, { chose: "model", dart: false, check: () => new Promise(() => {}) });
  await expect(p.camera.getByText("Checking which number is the 20.")).toBeVisible({ timeout: 30_000 });
  await expect(p.camera.getByText(LIGHT_SIDE)).toHaveCount(0);
  await p.ctx.close();
});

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

for (const [size, viewport] of Object.entries(SIZES))
  test(`asks to reload when Knurl got another camera model while the page was open: ${size}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, dart: false });
    await expect(p.question).toBeVisible();
    const model = `**/models/${manifest.file}`;
    await p.ctx.unroute(model);
    await p.ctx.route(model, (route) => route.fulfill({ status: 404 }));
    await letCameraCount(p.camera);
    await expect(p.panel.getByRole("heading")).toHaveText("Knurl was updated", { timeout: 30_000 });
    await expect(p.panel.getByRole("paragraph")).toHaveText("Reload this page to use the camera.");
    await noProblems(p.camera, "updated");
    await shot(p.camera, `updated-${size}`);
    // People can go on by hand, and the camera is off.
    await expect(p.camera.locator("video")).toHaveCount(0);
    await p.start();
    const reload = p.panel.getByRole("button", { name: "Reload" });
    await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeInViewport({ ratio: 1 });
    await expect(reload).toBeVisible();
    await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect(p.tv.getByText("Dart 2 of 3")).toBeVisible();
    await noProblems(p.camera, "updated, in a game");
    await shot(p.camera, `updated-playing-${size}`);
    // After that it is the page of today, which has the model of today. Here that is the question whether it has one.
    const loaded = p.camera.waitForEvent("load");
    await reload.click();
    await loaded;
    await expect(p.panel.getByRole("heading")).toHaveText("The camera can't count on this server");
    await p.ctx.close();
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
    await expect(p.status).toHaveText("Starting");
    await expect(p.line).toHaveText("Darts don't count yet. Tap them below.");
    const name = await p.nameAt();
    await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
    await expect(p.line).toHaveText("The camera counts the next one.");
    expect(await p.nameAt()).toBe(name);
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
    expect(await p.nameAt()).toBe(name);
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
    expect(await p.nameAt()).toBe(name);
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
    expect(await p.nameAt()).toBe(name);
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
    // A new dart in the same place counts once the board was empty for 3 seconds.
    await p.camera.waitForTimeout(4000);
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

test("a dart after the win belongs to the turn again when the win is taken back", async ({ browser }) => {
  const p = await phone(browser, { chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.tv.evaluate(async (room) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    const send = (m: object) => ws.send(JSON.stringify(m));
    send({ type: "hello", protocol: 4, room, role: "remote" });
    send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 50 } });
    Object.assign(window, { send });
  }, p.code);
  const send = (m: object) => p.tv.evaluate((x) => (window as unknown as { send: (m: object) => void }).send(x), m);
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await send({ type: "throw", dart: { segment: "DB" } });
  await expect(p.camera.getByText("Darts don't count until the next game.")).toBeVisible();
  // What is in the first picture after the win was there before it.
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.camera.getByText("Dart seen, but there's no game.", { exact: false })).toBeVisible();
  await send({ type: "correct", turn: 0, index: 0, dart: { segment: "SB" } });
  await expect(p.camera.getByTestId("camera-player")).toBeVisible();
  await p.camera.waitForTimeout(1500);
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.line).toBeEmpty();
  await p.ctx.close();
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
  await expect(top).toHaveText("Camera");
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

test("a reload in the middle of a turn, with the darts already out, never gives the next player's dart to this one", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { dart: false, chose: "model" });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  // The dart comes out while the page loads again.
  await p.camera.evaluate(() => sessionStorage.setItem("e2e.dart", "out"));
  await p.camera.reload();
  await expect(p.status).toHaveText("Finish this turn", { timeout: 30_000 });
  await expect(p.line).toHaveText("Tap the rest, then press Darts out.");
  const state = p.tv.locator(".tv-state");
  await expect(state).toHaveText("Finish this turn on the phone");
  await putDart(p.camera, true);
  await p.camera.waitForTimeout(2500);
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(3500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await expect(state).toHaveText("Finish this turn on the phone");
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  // What is in the first picture after the press is old, and nobody throws that soon.
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await p.ctx.close();
});
