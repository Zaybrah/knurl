/** What the camera page says during a game when the camera can't count, or counts nothing. SHOTS=<folder> */
import { expect, test, type Page } from "@playwright/test";
import { noProblems, phone, shot, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const PLAYING = { ...SIZES, "360x640": { width: 360, height: 640 }, "844x390": { width: 844, height: 390 } };

for (const [size, viewport] of Object.entries(PLAYING))
  test(`asks for darts from before the game, and then whether the board is empty: ${size}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const p = await phone(browser, { viewport, chose: "model" });
    const picture = p.camera.locator(".camera-picture");
    const empty = p.camera.getByRole("button", { name: "The board is empty: count again" });
    const asks = p.camera.getByRole("button", { name: "Board empty? Count again" });
    // In landscape there is no room for the line beside so small a picture, except for this question.
    const says = async (status: string, line: string) => {
      await expect(p.status).toHaveText(status);
      await expect(p.line).toHaveText(line);
      if (line) await expect(p.line).toBeVisible({ visible: viewport.height > 500 || status === "Board empty?" });
      return p.nameAt();
    };
    await expect(p.counts).toContainText("Dart seen", { timeout: 30_000 });
    await p.start();
    const name = await says("Take all darts out", "Not counted? Tap below.");
    await expect(picture).toHaveClass(/is-neutral/);
    await noProblems(p.camera, "darts from before");
    await shot(p.camera, `from-before-${size}`);
    await p.camera.getByText("Camera settings", { exact: true }).click();
    await expect(empty).toHaveCount(0);
    // The menu below it isn't cut short: its text is narrower than what is left beside the arrow.
    const room = await p.camera.locator("select:visible").evaluate((menu: HTMLSelectElement) => {
      const c = document.createElement("canvas").getContext("2d")!;
      const { font, fontStretch } = getComputedStyle(menu);
      c.font = font;
      const text = c.measureText(menu.selectedOptions[0]!.text).width;
      return { stretch: fontStretch, room: menu.clientWidth - 24 - text };
    });
    expect(room.room, JSON.stringify(room)).toBeGreaterThanOrEqual(0);
    await p.camera.waitForTimeout(10_000);
    await expect(p.status).toHaveText("Take all darts out");
    await expect(p.status).toHaveText("Board empty?", { timeout: 10_000 });
    expect(await says("Board empty?", "If so, press here. If not, tap your darts.")).toBeCloseTo(name, 0);
    // What people press covers the line too.
    const area = await asks.evaluate((e) => {
      const { height } = getComputedStyle(e, "::after");
      return parseFloat(height);
    });
    expect(area).toBeGreaterThanOrEqual(47.5);
    await expect(picture).toHaveClass(/is-neutral/);
    // It is the first thing under Camera settings.
    const settings = p.camera.getByTestId("camera-settings").locator(".stack").first();
    await expect(settings.locator(":scope > *").first().getByRole("button")).toHaveText(
      "The board is empty: count again",
    );
    await expect(empty).toHaveAccessibleDescription("Only press this when no dart is left in the board.");
    expect((await empty.boundingBox())!.height).toBeGreaterThanOrEqual(47.5);
    await noProblems(p.camera, "board empty?");
    await p.camera.locator("#board-empty-when").scrollIntoViewIfNeeded();
    await shot(p.camera, `board-empty-${size}`);

    // Then the settings close, and people see that it worked. A keyboard goes on where it was.
    if (size === "390x844") await empty.click();
    else {
      // The quick way is the status itself, and there the settings are closed.
      await p.camera.getByText("Camera settings", { exact: true }).click();
      await asks.scrollIntoViewIfNeeded();
      const line = (await p.line.boundingBox())!;
      await p.camera.mouse.click(line.x + 10, line.y + line.height - 4);
      await expect(p.camera.locator("#camera-says")).toBeFocused();
      await expect(asks).toHaveCount(0);
    }
    expect(await says("Counting darts", "")).toBeCloseTo(name, 0);
    await expect(p.status).toBeInViewport({ ratio: 1 });
    await expect(p.camera.getByTestId("camera-settings")).not.toHaveAttribute("open");
    if (size === "390x844") await expect(p.camera.getByText("Camera settings", { exact: true })).toBeFocused();
    await expect(picture).toHaveClass(/is-ok/);
    await expect(empty).toHaveCount(0);
    // What it took for a dart stays where it is and doesn't count, and nobody's turn ended.
    await p.camera.waitForTimeout(2000);
    await expect(p.tv.getByTestId("score-0")).toHaveText("501");
    await expect(p.tv.getByText("Dart 1 of 3")).toBeVisible();
    // An old dart has to be gone for 5 seconds before a new one counts in the same place.
    await putDart(p.camera, false);
    await p.camera.waitForTimeout(6000);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");
    await says("Counting darts", "");

    // The visit is complete.
    const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
    for (let i = 0; i < 2; i++) await miss.click();
    expect(await says("Take the darts out", "")).toBeCloseTo(name, 0);
    await expect(picture).toHaveClass(/is-ok/);
    await p.ctx.close();
  });

test("asks for darts that stay in after another camera ended the turn, once people had time to take them out", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  // An outside camera, which doesn't say what it is looking at.
  await p.tv.evaluate(async (room) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    const joined = new Promise((r) => (ws.onmessage = r));
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera", name: "Rig" }));
    await joined;
    ws.send(JSON.stringify({ type: "takeout" }));
  }, p.code);
  const player = p.camera.getByTestId("camera-player");
  await expect(player).toHaveText("Player 2 to throw");
  await p.camera.waitForTimeout(8000);
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.status).toHaveText("Take all darts out", { timeout: 5000 });
  // It ends nobody's turn when they come out.
  await putDart(p.camera, false);
  await expect(p.status).toHaveText("Counting darts");
  await p.camera.waitForTimeout(1500);
  await expect(player).toHaveText("Player 2 to throw");

  // When a person ends the turn, what stays in the board is old, and new darts count.
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451");
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect(player).toHaveText("Player 1 to throw");
  await p.camera.waitForTimeout(12_000);
  await expect(p.status).toHaveText("Counting darts");
  await p.ctx.close();
});

test("asks whether the darts are out when it keeps waiting for that after a whole turn, but not while people tap it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await phone(browser, { chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  // Something in the board that looks like a dart, for good.
  await putDart(p.camera, true);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await p.camera.reload();
  await expect(p.status).toHaveText("Take old darts out", { timeout: 30_000 });
  const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
  await miss.click();
  await p.camera.waitForTimeout(32_000);
  await expect(p.status).toHaveText("Tap this turn");
  for (let i = 0; i < 2; i++) await miss.click();
  await expect(p.status).toHaveText("Take the darts out");
  await expect(p.line).toHaveText("Then the camera counts.");
  // Not that the board is empty: that would leave the turn on.
  await p.camera.waitForTimeout(25_000);
  await expect(p.status).toHaveText("Take the darts out");
  await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
  await expect(p.line).toHaveText("Press Darts out before the next throw.");
  await expect(p.camera.getByRole("button", { name: /Board empty|board is empty/ })).toHaveCount(0);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect(p.status).toHaveText("Counting darts");
  await p.ctx.close();
});

test("says after a minute that it saw no dart, and to move the phone when it is far away", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts");
  const name = await p.nameAt();
  await p.camera.waitForTimeout(50_000);
  await expect(p.line).toBeEmpty();
  await expect(p.line).toHaveText("No darts seen yet. Tap them below.", { timeout: 20_000 });
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await noProblems(p.camera, "nothing seen");
  await shot(p.camera, "nothing-seen-320x568");
  await p.farther();
  await expect(p.line).toHaveText("Tap darts below, or move the phone closer.", { timeout: 15_000 });
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await shot(p.camera, "move-closer-320x568");
  await p.ctx.close();
});

test("asks to aim at the bull when the board is cut off in the picture, only while waiting for a game", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false, close: true });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const hint = p.camera.getByText(
    "Aim the phone at the bull, until the whole board is in this picture. Still cut off? Move it back a little.",
  );
  await expect(hint).toBeVisible({ timeout: 6000 });
  await expect(p.camera.getByText("The real 20 must be between the long lines", { exact: false })).toHaveCount(0);
  await noProblems(p.camera, "cut off");
  await shot(p.camera, "cut-off-320x568");
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await expect(hint).toHaveCount(0);
  await expect(p.line).toBeEmpty();
  await p.ctx.close();
});

test("takes the main camera, and asks to move a phone back that stood right for the wide-angle one", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const p = await phone(browser, {
    viewport: SIZES["390x844"],
    chose: "model",
    dart: false,
    close: true,
    wide: "opens",
  });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  expect(await p.cameras()).toBe(2);
  const used = await p.camera
    .getByTestId("camera-video")
    .evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getVideoTracks()[0]!.label);
  expect(used).toBe("camera2 0, facing back");
  await expect(
    p.camera.getByText("until the whole board is in this picture. Still cut off? Move it back a little."),
  ).toBeVisible({ timeout: 6000 });
  // It still counts where it stands.
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await p.ctx.close();
});

for (const [wide, asksAgain] of [
  ["refuses", true],
  ["hangs", false],
] as const)
  test(`still has a camera when the main one ${wide} and the first one is busy, and ${asksAgain ? "tries" : "doesn't try"} that the next time`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const p = await phone(browser, { viewport: SIZES["390x844"], chose: "model", dart: false, wide });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    const live = () =>
      p.camera.evaluate(() =>
        (window as unknown as { streams: MediaStream[] }).streams
          .flatMap((s) => s.getTracks())
          .filter((t) => t.readyState === "live")
          .map((t) => t.label),
      );
    expect(await live()).toEqual(["camera2 2, facing back"]);
    expect(await p.cameras()).toBeGreaterThan(3);
    await p.camera.reload();
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    expect([(await p.cameras()) > 1, await live()]).toEqual([asksAgain, ["camera2 2, facing back"]]);
    await p.ctx.close();
  });

test("says that people can tap when the camera has a problem, but not without a connection or in a full turn", async ({
  browser,
}) => {
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts");
  const name = await p.nameAt();
  await p.see(false);
  await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
  await expect(p.line).toHaveText("Tap darts below.");
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await noProblems(p.camera, "board not in view");
  await shot(p.camera, "not-in-view-320x568");
  await p.ctx.setOffline(true);
  await expect(p.bar).toContainText("Offline");
  await expect(p.line).toBeEmpty();
  await expect(p.status).toHaveText("Board not in view");
  await p.ctx.setOffline(false);
  await expect(p.line).toHaveText("Tap darts below.", { timeout: 15_000 });
  const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
  for (let i = 0; i < 3; i++) await miss.click();
  await expect(p.line).toBeEmpty();
  await expect(p.status).toHaveText("Board not in view");

  // The longest texts, on the smallest screen: each fits above the name.
  await p.see(true);
  const texts = [
    ["Starting", "Darts don't count yet. Tap them below."],
    ["Take all darts out", "Not counted? Tap below."],
    ["Board empty?", "If so, press here. If not, tap your darts."],
    ["Darts out?", "Press Darts out before the next throw."],
    ["Counting darts", "Tap darts below, or aim the phone at the bull."],
    ["Counting darts", "Tap darts below, or move the phone closer."],
    ["Counting darts", "Tap darts below, or move the phone to the front."],
    ["Camera unavailable", "Tap darts below."],
  ];
  const free = await p.camera.locator(".camera-side").evaluate((side, all) => {
    return all.map(([status, line]) => {
      // A copy: React loses its place when its own text is changed.
      const copy = side.cloneNode(true) as HTMLElement;
      copy.querySelector("[data-testid=detector-status]")!.textContent = status!;
      copy.querySelector("[data-testid=counting-line]")!.textContent = line!;
      side.replaceWith(copy);
      const [now, top] = [".camera-now", ".camera-name"].map((c) => copy.querySelector(c)!.getBoundingClientRect());
      copy.replaceWith(side);
      return Math.round((top!.top - now!.bottom) * 10) / 10;
    });
  }, texts);
  for (const [i, room] of free.entries()) expect(room, texts[i]!.join(": ")).toBeGreaterThanOrEqual(0);
  await p.ctx.close();
});

test("says that it saw no darts after a turn that people entered by hand, until it counts one again", async ({
  browser,
}) => {
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts");
  const player = p.camera.getByTestId("camera-player");
  const press = (name: string) => p.camera.getByRole("button", { name, exact: true }).click();
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await putDart(p.camera, false);
  await expect(player).toHaveText("Player 2 to throw");
  await expect(p.line).toBeEmpty();
  const name = await p.nameAt();
  // Someone skips a turn: that says nothing about the camera.
  await press("Darts out");
  await expect(player).toHaveText("Player 1 to throw");
  await expect(p.line).toBeEmpty();
  // A turn that was tapped in.
  await press("Miss");
  await press("Darts out");
  await expect(player).toHaveText("Player 2 to throw");
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.line).toHaveText("No darts seen lately. Tap them below.");
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await noProblems(p.camera, "a missed turn");
  await shot(p.camera, "missed-turn-320x568");
  // A dart in the same place is only new when the old one has been gone for 5 seconds.
  await p.camera.waitForTimeout(6000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451");
  await expect(p.line).toBeEmpty();

  // It starts in the middle of a turn, and then the connection goes: the board can't be tapped.
  await p.camera.reload();
  await expect(p.status).toHaveText("Tap this turn", { timeout: 30_000 });
  await p.ctx.setOffline(true);
  await expect(p.status).toHaveText("Not counting yet");
  await expect(p.line).toBeEmpty();
  await shot(p.camera, "offline-turn-320x568");
  await p.ctx.setOffline(false);
  await expect(p.status).toHaveText("Tap this turn", { timeout: 15_000 });
  await p.ctx.close();
});

for (const [size, viewport] of Object.entries({ ...SIZES, "844x390": PLAYING["844x390"] }))
  test(`asks whether the darts are out when a weak one drops out of sight: ${size}`, async ({ browser }) => {
    test.setTimeout(90_000);
    const p = await phone(browser, { viewport, chose: "model", dart: false, confidence: 0.4 });
    const picture = p.camera.locator(".camera-picture");
    const player = p.camera.getByTestId("camera-player");
    const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await p.start();
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");
    const name = await p.nameAt();

    // Nobody was in front of the board, so the turn stays.
    await putDart(p.camera, false);
    await p.camera.waitForTimeout(3500);
    await expect(p.status).toHaveText("Counting darts");
    await expect(p.status).toHaveText("Darts out?", { timeout: 5000 });
    await expect(p.line).toHaveText("Then press Darts out. If not, throw on.");
    await expect(p.line).toBeVisible({ visible: viewport.height > 500 });
    await expect(picture).toHaveClass(/is-ok/);
    expect(await p.nameAt()).toBeCloseTo(name, 0);
    await expect(player).toHaveText("Player 1 to throw");
    await noProblems(p.camera, "darts out, one dart");
    await shot(p.camera, `darts-out-1-${size}`);
    // The camera sees it again: it was there all the time, and doesn't count twice.
    await putDart(p.camera, true);
    await expect(p.status).toHaveText("Counting darts");
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");

    // Someone taps the next two while it is out of sight.
    await putDart(p.camera, false);
    await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
    await miss.click();
    await expect(p.status).toHaveText("Counting darts");
    await miss.click();
    await expect(p.status).toHaveText("Take the darts out");
    await expect(p.status).toHaveText("Darts out?", { timeout: 5000 });
    await expect(p.line).toHaveText("Press Darts out before the next throw.");
    expect(await p.nameAt()).toBeCloseTo(name, 0);
    await noProblems(p.camera, "darts out, three darts");
    await shot(p.camera, `darts-out-3-${size}`);

    // Then somebody comes to take them out: no need to press anything.
    await p.see(false);
    await expect(p.status).not.toHaveText("Darts out?", { timeout: 2000 });
    await expect(player).toHaveText("Player 1 to throw");
    // Out of view for less than half a second is a missed look, not a person.
    await p.camera.waitForTimeout(1000);
    await p.see(true);
    await expect(player).toHaveText("Player 2 to throw");
    await expect(p.status).toHaveText("Counting darts");

    // Or somebody presses it.
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-1")).toHaveText("451");
    await putDart(p.camera, false);
    await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await expect(player).toHaveText("Player 1 to throw");
    await expect(p.status).toHaveText("Counting darts");
    // The board has been empty for a while, so a new dart in the same place counts.
    await p.camera.waitForTimeout(3500);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-0")).toHaveText("401");
    await p.ctx.close();
  });

/** What the camera page tells the room about itself, after a reload. */
async function statuses(camera: Page) {
  type Status = { type: string; doubtsDartsOut?: boolean; asksDartsOut?: boolean };
  const told: Status[] = [];
  camera.on("websocket", (ws) =>
    ws.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload)) as Status;
      if (message.type === "camera.status") told.push(message);
    }),
  );
  await camera.reload();
  return told;
}

test("tells the room at once that it doubts, and asks again only after a new wait when a dart is taken back", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, confidence: 0.4 });
  const told = await statuses(p.camera);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  expect(told.some((m) => m.doubtsDartsOut)).toBe(false);
  await putDart(p.camera, false);
  await expect.poll(() => told.at(-1)?.doubtsDartsOut, { timeout: 3000 }).toBe(true);
  expect(told.at(-1)!.asksDartsOut).toBeUndefined();
  await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
  await expect.poll(() => told.at(-1)?.asksDartsOut, { timeout: 3000 }).toBe(true);
  expect(told.at(-1)!.doubtsDartsOut).toBe(true);
  await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(p.status).toHaveText("Counting darts");
  await remote.getByRole("button", { name: "Undo" }).click();
  await p.camera.waitForTimeout(2500);
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.status).toHaveText("Darts out?", { timeout: 5000 });
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect.poll(() => told.at(-1)?.doubtsDartsOut, { timeout: 3000 }).toBeUndefined();
  await p.ctx.close();
});

test("doesn't ask when the only dart was taken back", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, confidence: 0.4 });
  const told = await statuses(p.camera);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await putDart(p.camera, false);
  await expect.poll(() => told.at(-1)?.doubtsDartsOut, { timeout: 3000 }).toBe(true);
  // Darts out would give the player three misses.
  for (let i = 0; i < 14; i++) {
    await p.camera.waitForTimeout(500);
    await expect(p.status).toHaveText("Counting darts", { timeout: 1 });
  }
  expect(told.some((m) => m.asksDartsOut)).toBe(false);
  // With a dart in the turn it does.
  await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
  await p.ctx.close();
});
