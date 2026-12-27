/** A camera that doesn't get going: what the TV, the remote and the phone say. SHOTS=<folder> */
import { expect, test, type Page } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { expectOpen, handled } from "./helpers";
import { room } from "./tv-room";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/not-counting-${name}.png` });
};
const TAP = "Tap this turn, then press Next";
const REST = "Tap the rest, then press Next";
const YET = "The camera isn't counting yet. Tap this turn, then press Next player.";

test("the TV and the remote say how to get through the turn, and Next solves it", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  const state = p.tv.locator(".tv-state");
  const device = p.tv.getByTestId("device-camera");
  await expect(state).toHaveText("Dart 1 of 3");
  // Something in the board that looks like a dart, for good, and the page starts again.
  await putDart(p.camera, true);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await p.camera.reload();
  await expect(p.status).toHaveText("Take old darts out", { timeout: 30_000 });
  // Without a remote.
  await expect(state).toHaveText("Tap this turn on the phone", { timeout: 10_000 });
  await expect(device).toHaveText("Camera: not counting");
  await expect(device.locator("svg")).toBeVisible();
  const remote = await p.ctx.newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  await expect(state).toHaveText(TAP);
  const hint = remote.getByTestId("remote-hint");
  await expect(hint).toHaveText(YET, { timeout: 10_000 });
  expect(await hint.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  await noProblems(remote, "not counting yet");
  await shot(remote, "remote-320x568");

  // As soon as the phone asks something, that is what people have to look at.
  await expect(p.status).toHaveText("Board empty?", { timeout: 20_000 });
  await expect(device).toHaveText("Check the camera phone");
  await noProblems(p.camera, "board empty?");
  await shot(p.camera, "phone-320x568");
  await shot(p.tv, "tv-1280x720");

  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(state).toHaveText(REST);
  await expect(hint).toHaveText("The camera isn't counting this turn. Tap the rest, then press Next player.");
  await remote.getByRole("button", { name: "Next player" }).click();
  // It gets going by itself now, and nothing flashes by.
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(hint).toHaveText("Tap where the dart landed");
  for (let i = 0; i < 30; i++) {
    expect([await state.textContent(), await hint.textContent()]).toEqual(["Dart 1 of 3", "Tap where the dart landed"]);
    await p.tv.waitForTimeout(200);
  }
  await expect(p.status).toHaveText("Counting darts");
  await expect(device).toHaveText("Camera");
  await p.ctx.close();
});

test("one press on the phone gets it going, and the TV stops asking", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { viewport: { width: 568, height: 320 }, chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await putDart(p.camera, true);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await p.camera.reload();
  const asks = p.camera.getByRole("button", { name: "Board empty? Count again" });
  await expect(asks).toBeVisible({ timeout: 60_000 });
  await expect(p.line).toHaveText("If so, press here. If not, tap your darts.");
  await expect(p.line).toBeVisible();
  const name = await p.nameAt();
  await noProblems(p.camera, "board empty? on its side");
  await shot(p.camera, "phone-568x320");
  const device = p.tv.getByTestId("device-camera");
  await expect(device).toHaveText("Check the camera phone");
  await asks.click();
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.camera.locator("#camera-says")).toBeFocused();
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await expect(device).toHaveText("Camera", { timeout: 5000 });
  await expect(p.tv.locator(".tv-state")).toHaveText("Dart 1 of 3");
  await p.ctx.close();
});

const players = ["Bartholomeus van den Ber", "Bob"];
/** This text is on one line and not cut short, beside a long name, and the page isn't wider than any TV. */
const fitsOn = async (tv: Page, text: string) => {
  const asks = tv.getByText(text, { exact: true });
  await expect(asks).toBeVisible({ timeout: 10_000 });
  for (const [width, height] of [
    [1920, 1080],
    [1024, 576],
    [1280, 720],
  ] as const) {
    await tv.setViewportSize({ width, height });
    const at = await asks.evaluate((e) => {
      const [text, place] = [e.getBoundingClientRect(), e.parentElement!.getBoundingClientRect()];
      const room = Math.min(text.left - place.left, place.right - text.right);
      return { room, cut: e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0, lines: e.getClientRects().length };
    });
    expect([at.room >= -0.5, at.cut, at.lines], `${text} at ${width}`).toEqual([true, false, 1]);
    expect(await tv.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
};

test("it fits on every TV, and waits a few seconds", async ({ page: tv }) => {
  test.setTimeout(120_000);
  const { start, code } = await room(tv);
  const says = (status: string, more: object = {}) => handled(tv, "camera", { type: "camera.status", status, ...more });
  const remote = await tv.context().newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  const device = tv.getByTestId("device-camera");
  for (const [name, config] of [
    ["x01", { kind: "x01", players, startScore: 501 }],
    ["cricket", { kind: "cricket", players }],
  ] as const) {
    await says("watching");
    await start(config);
    await says("starting");
    await tv.waitForTimeout(3000);
    await expect(tv.getByText(TAP, { exact: true })).toHaveCount(0);
    // It repeats that every few seconds, as the camera page does.
    await says("starting");
    await fitsOn(tv, TAP);
    await expect(device).toHaveText("Camera: not counting");
    await noProblems(tv, `not counting, ${name}`);
    await shot(tv, `tv-${name}`);
    await says("watching");
    await expect(tv.getByText(TAP, { exact: true })).toHaveCount(0);
    await expect(device).toHaveText("Camera");
  }
});

/** Another camera in the room, that says what the test tells it to: `handled(page, "second", …)`. */
const second = (page: Page, room: string) =>
  page.evaluate(
    async ([room, protocol]) => {
      const w = window as unknown as { sockets?: Record<string, WebSocket> };
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "camera" }));
      w.sockets = { ...w.sockets, second: ws };
    },
    [room, PROTOCOL_VERSION] as const,
  );
const COUNTS = { type: "camera.status", status: "watching" };

test("asks for a dart that it may have missed, and for Next when a whole turn stays", async ({ page: tv }) => {
  test.setTimeout(150_000);
  const { start, hand, code } = await room(tv);
  const says = (more: object) => handled(tv, "camera", { ...COUNTS, ...more });
  await says({});
  await start({ kind: "x01", players, startScore: 501 });
  const state = tv.locator(".tv-state");
  const device = tv.getByTestId("device-camera");
  await says({ asksEmpty: true });
  await expect(device).toHaveText("Check the camera phone");
  await expect(state).toHaveText("Dart 1 of 3");
  const remote = await tv.context().newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await hand({ type: "throw", dart: { segment: "S1" } });
  await expect(state).toHaveText("Dart missing? Tap it in");
  const hint = remote.getByTestId("remote-hint");
  await expect(hint).toHaveText("The camera may have missed a dart. Not in the score? Tap where it landed.");
  await fitsOn(tv, "Dart missing? Tap it in");
  await noProblems(tv, "dart missing");
  await shot(tv, "tv-dart-missing");
  await shot(remote, "remote-dart-missing");
  await says({});
  await expect(state).toHaveText("Dart 2 of 3");

  for (const segment of ["S1", "S1"]) await hand({ type: "throw", dart: { segment } });
  await expect(state).toHaveText("Take the darts out");
  await tv.waitForTimeout(25_000);
  await expect(state).toHaveText("Take the darts out");
  await expect(state).toHaveText("Darts out? Press Next", { timeout: 8000 });
  await expect(hint).toHaveText("Visit done. Darts out, then Next player");
  await shot(tv, "tv-darts-out");
  await remote.close();
  await fitsOn(tv, "Darts out? Press it on the phone");
  await shot(tv, "tv-darts-out-no-remote");
  await hand({ type: "undo" });
  await expect(state).toHaveText("Dart 3 of 3");
});

test("only the top bar says that one of two cameras doesn't count", async ({ page: tv }) => {
  test.setTimeout(120_000);
  const { start, hand, code } = await room(tv);
  await second(tv, code);
  await handled(tv, "second", COUNTS);
  await handled(tv, "camera", { type: "camera.status", status: "starting" });
  await start({ kind: "cricket", players });
  const device = tv.getByTestId("device-camera");
  await tv.waitForTimeout(25_000);
  await expect(device).toHaveText("2 cameras");
  await expect(device).toHaveText("1 of 2 cameras isn't counting", { timeout: 10_000 });
  await fitsOn(tv, "Dart 1 of 3");
  await noProblems(tv, "one of two");
  await shot(tv, "tv-one-of-two");
  // All of it at once: no remote, and a turn that stays.
  for (const segment of ["S20", "S20", "S20"]) await hand({ type: "throw", dart: { segment } });
  await tv.waitForTimeout(28_000);
  await fitsOn(tv, "Darts out? Press it on the phone");
  await expect(device).toHaveText("1 of 2 cameras isn't counting");
  expect(await device.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await noProblems(tv, "one of two, and a turn that stays");
  await shot(tv, "tv-one-of-two-cricket");
  await handled(tv, "camera", COUNTS);
  await expect(device).toHaveText("2 cameras");

  // An old dart bothers one of them: the other one counts, so nobody has to go there.
  await hand({ type: "takeout" });
  await hand({ type: "throw", dart: { segment: "S20" } });
  await handled(tv, "camera", { ...COUNTS, asksEmpty: true });
  await tv.waitForTimeout(1500);
  await expect(device).toHaveText("2 cameras");
  await expect(tv.getByText("Dart 2 of 3", { exact: true })).toBeVisible();
  await handled(tv, "second", { type: "camera.status", status: "no-board" });
  await expect(device).toHaveText("Check the camera phone", { timeout: 20_000 });
});

for (const [size, viewport] of Object.entries({ "320x568": SIZES["320x568"], "568x320": { width: 568, height: 320 } }))
  test(`a phone beside a camera that counts begins with one press, or with the next turn: ${size}`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await second(p.tv, p.code);
    await handled(p.tv, "second", COUNTS);
    await p.start();
    const wait = async () => {
      await p.camera.reload();
      await expect(p.status).toHaveText("Not counting yet", { timeout: 30_000 });
      await expect(p.line).toHaveText("Another camera counts.");
    };
    await putDart(p.camera, true);
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await wait();
    const name = await p.nameAt();
    const asks = p.camera.getByRole("button", { name: "Not counting yet. Board empty? Count again" });
    await p.camera.waitForTimeout(24_000);
    await expect(asks).toHaveCount(0);
    await expect(asks).toBeVisible({ timeout: 12_000 });
    await expect(p.line).toHaveText("Board empty? Press here.");
    await expect(p.line).toBeVisible();
    expect(await p.nameAt()).toBeCloseTo(name, 0);
    await noProblems(p.camera, "beside one that counts");
    await shot(p.camera, `phone-beside-${size}`);
    await asks.click();
    await expect(p.status).toHaveText("Counting darts");

    await wait();
    await handled(p.tv, "second", { type: "throw", dart: { segment: "S1" }, source: "test" });
    await handled(p.tv, "second", { type: "takeout", source: "test" });
    await expect(p.status).toHaveText("Counting darts");
    await p.ctx.close();
  });

test("asks nobody to tap in the computer's turn or after a won leg", async ({ page: tv }) => {
  test.setTimeout(120_000);
  const { start, hand, code } = await room(tv);
  const remote = await tv.context().newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  const state = tv.locator(".tv-state");
  const hint = remote.getByTestId("remote-hint");
  await handled(tv, "camera", { type: "camera.status", status: "starting" });
  const players = ["Ann", "Computer 40"];
  await start({ kind: "x01", players, startScore: 501, computer: { player: 1, average: 40 } });
  await expect(state).toHaveText(TAP, { timeout: 10_000 });
  await expect(hint).toHaveText(YET);
  for (const segment of ["S1", "S1", "S1"]) await hand({ type: "throw", dart: { segment } });
  await expect(state).toHaveText("Take the darts out");
  await expect(hint).toHaveText("Visit done. Darts out, then Next player");
  await hand({ type: "takeout" });
  const turn = () => tv.evaluate(() => (window as unknown as { game: { turn: number } }).game.turn);
  await expect.poll(turn).toBe(1);
  // Longer than it takes to say it in a new turn, or this proves nothing.
  const since = Date.now();
  let lasted = 0;
  for (;;) {
    const said = [await state.textContent(), await hint.textContent()];
    if ((await turn()) !== 1) break;
    lasted = Date.now() - since;
    expect(said.join()).not.toMatch(/Tap|isn't counting/);
    await tv.waitForTimeout(150);
  }
  expect(lasted).toBeGreaterThan(3000);
  await expect(state).toHaveText(TAP, { timeout: 5000 });

  await start({ kind: "x01", players: ["Ann", "Bob"], startScore: 40, legs: 2 });
  await expect(state).toHaveText(TAP, { timeout: 10_000 });
  await hand({ type: "throw", dart: { segment: "D20" } });
  await expect(hint).toHaveText("Ann wins leg 1. Start the next leg when ready");
  await tv.waitForTimeout(3000);
  await expect(hint).toHaveText("Ann wins leg 1. Start the next leg when ready");
  await expect(tv.getByText(/^(Tap|Finish|Darts out)/)).toHaveCount(0);
});
