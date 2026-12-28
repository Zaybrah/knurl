/** The camera left out a dart, because it can be anyone's, and people are asked to look for it. SHOTS=<folder> */
import { expect, test } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen, handled } from "./helpers";
import { room } from "./tv-room";

test("the phone and the TV say that a dart may be missing, until somebody taps it or the board is empty", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(1500);
  const state = p.tv.locator(".tv-state");
  const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
  /** Somebody is in front of the board for so long that a dart in it can be anyone's. */
  const throwsUnseen = async (taps = false) => {
    await p.see(false);
    await p.camera.waitForTimeout(11_000);
    if (taps) {
      await expect(p.line).toHaveText("Tap darts below.");
      await miss.click();
    }
    await putDart(p.camera, true);
    await p.see(true);
    if (!taps) await expect(p.status).toHaveText("Dart missing?", { timeout: 10_000 });
  };
  await throwsUnseen();
  await expect(p.line).toHaveText("Not in the score? Tap it below.");
  await expect(p.camera.locator(".camera-picture")).toHaveClass(/is-ok/);
  await expect(state).toHaveText("Dart missing? Tap it in");
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await noProblems(p.camera, "dart missing");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/missing-phone-320.png` });
  await miss.click();
  await expect(p.status).toHaveText("Counting darts");
  await expect(state).toHaveText("Dart 2 of 3");

  // Nobody taps the next player's, and it comes out.
  const out = p.camera.getByRole("button", { name: "Darts out" });
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(6000);
  await out.click();
  await throwsUnseen();
  await putDart(p.camera, false);
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await expect(state).toHaveText("Dart 1 of 3");

  // Now somebody taps it while nobody sees the board, as the page asks. Then it isn't missing.
  await p.camera.waitForTimeout(6000);
  await throwsUnseen(true);
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  for (let i = 0; i < 8; i++) {
    await p.camera.waitForTimeout(500);
    await expect(p.status).toHaveText("Counting darts");
  }
  await expect(state).toHaveText("Dart 2 of 3");
  await p.ctx.close();
});

test("a dart that lands where one of the turn before just came out isn't counted, and people hear of it", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  // Somebody goes to the next player with the dart still in the board. Then it is pulled.
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  const state = p.tv.locator(".tv-state");
  await expect(state).toHaveText("Dart 1 of 3");
  await p.camera.waitForTimeout(1500);
  await expect(p.status).not.toHaveText("Dart missing?");
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(2500);

  await putDart(p.camera, true);
  // Not at once: an old one can show for a moment between two hands.
  await p.camera.waitForTimeout(1500);
  await expect(p.status).not.toHaveText("Dart missing?");
  await expect(p.status).toHaveText("Dart missing?", { timeout: 5000 });
  await expect(p.line).toHaveText("Not in the score? Tap it below.");
  await expect(state).toHaveText("Dart missing? Tap it in");
  await expect(p.tv.getByTestId("score-1")).toHaveText("501");
  if (process.env.SHOTS) {
    await p.camera.screenshot({ path: `${process.env.SHOTS}/ignored-phone-320.png` });
    await p.tv.screenshot({ path: `${process.env.SHOTS}/ignored-tv.png` });
  }
  await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(p.status).toHaveText("Counting darts");
  await expect(state).toHaveText("Dart 2 of 3");
  await p.ctx.close();
});

test("the TV and the remote ask for it in every game, before anything about the turn before", async ({ page: tv }) => {
  const { start, code } = await room(tv);
  const misses = (turn: number | null) =>
    handled(tv, "camera", { type: "camera.status", status: "watching", ...(turn !== null && { missesDart: turn }) });
  const shot = async (page: typeof tv, name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/missing-${name}.png` });
  };
  const asks = tv.getByText("Dart missing? Tap it in", { exact: true });
  const remote = await tv.context().newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  const hint = remote.getByTestId("remote-hint");
  const players = ["Bartholomeus van den Ber", "Bob"];
  /** In one line, and inside its place, on every TV. */
  const fits = async (name: string) => {
    await expect(asks).toBeVisible();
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
      expect([at.room >= -0.5, at.cut, at.lines], `${name} at ${width}`).toEqual([true, false, 1]);
    }
  };
  for (const [name, config] of [
    ["x01", { kind: "x01", players, startScore: 501 }],
    ["cricket", { kind: "cricket", players }],
  ] as const) {
    await start(config, "T20");
    await misses(0);
    await fits(name);
    await shot(tv, `tv-${name}`);
    await expect(hint).toHaveText("The camera may have missed a dart. Not in the score? Tap where it landed.");
    expect(await hint.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
    await noProblems(remote, `the remote asks for a dart, ${name}`);
    await shot(remote, `remote-${name}-320`);
    // It is about that turn only.
    await remote.getByRole("button", { name: "Next player" }).click();
    await expect(asks).toHaveCount(0);
    await expect(hint).toHaveText("Tap where the dart landed");
    await misses(1);
    await fits(`${name}, the second player`);
    await misses(null);
    await expect(asks).toHaveCount(0);
  }
});
