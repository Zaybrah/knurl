/** A game against the computer, on every screen. SHOTS=<folder> */
import { segmentCenter, type Segment } from "@knurl/rules";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { apiRoom, expectOpen } from "./helpers";
import { trainingPhone } from "./training-phone";
import { asOwner, trainingServer } from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/computer-${name}.png` });
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** Longer than a turn of the computer, on a computer that is busy. */
const ITS_TURN = { timeout: 20_000 };

async function screens(browser: Browser, { remote = true, tapping = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await expect(tv.getByTestId("room-code").first()).toHaveText(code);
  const open = async (role: "remote" | "camera") => {
    const page = await ctx.newPage();
    await page.setViewportSize(SIZES["320x568"]);
    await page.goto(`/r/${code}/${role}`);
    await expectOpen(page);
    return page;
  };
  return {
    ...{ ctx, tv, code, state: tv.locator(".tv-state") },
    remote: remote ? await open("remote") : null,
    camera: tapping ? await open("camera") : null,
  };
}

/** A game that the form can't make: so short that somebody wins at the first dart. */
const startShort = (page: Page, code: string, startScore: number, more: object = {}) =>
  page.evaluate(
    ([room, config]) =>
      new Promise<void>((resolve) => {
        const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
        ws.onopen = () => ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "scoreboard" }));
        ws.onmessage = (e) => {
          const { type, game } = JSON.parse(String(e.data)) as { type: string; game?: object | null };
          if (type === "welcome") ws.send(JSON.stringify({ type: "game.start", config }));
          if (type !== "state" || !game) return;
          ws.close();
          resolve();
        };
      }),
    [
      code,
      {
        ...{ kind: "x01", players: ["Ann", "Computer 100"], startScore, inMode: "straight", outMode: "straight" },
        ...{ legs: 2, computer: { player: 1, average: 100 }, ...more },
      },
    ] as const,
  );

test("the form offers the computer, with a level, in X01 and Cricket", async ({ browser }) => {
  const { ctx, remote, tv } = await screens(browser);
  const page = remote!;
  await page.getByLabel("Player 1 name").fill("Ann");
  await button(page, "Add the computer").click();
  const level = page.getByTestId("computer-level");
  await expect(level).toHaveText("Level: average 40");
  await expect(button(page, "Add the computer")).toHaveCount(0);
  // Somebody has to play against it.
  await expect(page.getByRole("button", { name: /^Remove player/ })).toHaveCount(0);
  await button(page, "Higher level").click();
  await button(page, "Higher level").click();
  await expect(level).toHaveText("Level: average 60");
  // The level fits beside its buttons, also the longest.
  for (let i = 0; i < 4; i++) await button(page, "Higher level").click();
  await expect(level).toHaveText("Level: average 100");
  await expect(button(page, "Higher level")).toBeDisabled();
  expect(await level.evaluate((e) => e.getClientRects().length)).toBe(1);
  expect(await level.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(30);
  await noProblems(page, "the form with the computer");
  await level.scrollIntoViewIfNeeded();
  await shot(page, "setup-320");
  await page.setViewportSize(SIZES["390x844"]);
  await level.scrollIntoViewIfNeeded();
  await shot(page, "setup-390");
  await page.setViewportSize(SIZES["320x568"]);

  await page.getByRole("radio", { name: "Cricket" }).click();
  await expect(level).toHaveText("Level: average 100");
  await page.getByText("About as good as somebody who averages 100 in 501.").scrollIntoViewIfNeeded();
  await noProblems(page, "the form with the computer in Cricket");
  await shot(page, "setup-cricket-320");
  await page.getByRole("radio", { name: "Practice" }).click();
  await page.getByText("The computer doesn't play practice games.").scrollIntoViewIfNeeded();
  await expect(level).toHaveCount(0);
  await shot(page, "setup-practice-320");
  await page.getByRole("radio", { name: "Match" }).click();
  await page.getByRole("radio", { name: "501" }).click();
  await expect(level).toHaveText("Level: average 100");
  await button(page, "Remove the computer").click();
  await button(page, "Add the computer").click();
  await expect(level).toHaveText("Level: average 100");

  await page.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("current-player")).toHaveText("Ann");
  await expect(tv.getByText("Computer 100", { exact: true })).toBeVisible();
  await ctx.close();
});

test("a practice game starts without the computer that is still in the form", async ({ browser }) => {
  const { ctx, remote, tv } = await screens(browser);
  const page = remote!;
  await page.getByLabel("Player 1 name").fill("Ann");
  await button(page, "Add the computer").click();
  await page.getByRole("radio", { name: "Practice" }).click();
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("current-player")).toHaveText("Ann");
  await expect(tv.getByText(/^Computer/)).toHaveCount(0);
  await ctx.close();
});

test("the form with the extra button fits on a small TV, above the QR code", async ({ browser }) => {
  const { ctx, tv } = await screens(browser, { remote: false });
  await button(tv, "or set one up here").click();
  const qr = tv.locator(".setup-join .k-qr");
  const fits = async (state: string) => {
    const code = (await qr.boundingBox())!;
    const rows = await tv
      .locator(".setup-players :is(.player-row, .k-btn)")
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().bottom));
    expect(code.y, `${state}: the QR code is below everything`).toBeGreaterThanOrEqual(Math.max(...rows));
    expect(code.y + code.height, `${state}: and on the screen`).toBeLessThanOrEqual(720);
    await noProblems(tv, state);
  };
  await expect(button(tv, "Add the computer")).toBeVisible();
  await shot(tv, "setup-tv-1280");
  await fits("two people");
  await button(tv, "Add the computer").click();
  await shot(tv, "setup-tv-1280-computer");
  await fits("one person and the computer");
  // Everyone who can play, and what the level means as long as there is room.
  const about = tv.getByText("Professionals average about 95.");
  await button(tv, "Higher level").click({ clickCount: 6, delay: 50 });
  await expect(tv.getByTestId("computer-level")).toHaveText("Level: average 100");
  for (let players = 3; players <= 6; players++) {
    await button(tv, "Add player").click();
    await fits(`${players} players`);
    await expect(about).toBeVisible({ visible: players <= 4 });
    expect(await tv.getByTestId("computer-level").evaluate((el) => el.getClientRects().length)).toBe(1);
    if (players === 4 || players === 6) await shot(tv, `setup-tv-1280-${players}`);
    await tv.getByRole("radio", { name: "Cricket" }).click();
    await fits(`${players} players in Cricket`);
    await expect(tv.getByText("About as good as somebody who averages 100 in 501.")).toBeVisible({
      visible: players <= 4,
    });
    if (players === 4) await shot(tv, "setup-tv-1280-cricket");
    await tv.getByRole("radio", { name: "501" }).click();
  }
  await expect(button(tv, "Add player")).toHaveCount(0);
  await ctx.close();
});

test("Cricket: the TV says who is next behind the points, also with a long name", async ({ browser }) => {
  const { ctx, remote, tv } = await screens(browser);
  const page = remote!;
  // As long as the form takes.
  const long = "Bartholomeus van de Berg";
  await page.getByRole("radio", { name: "Cricket" }).click();
  await page.getByLabel("Player 1 name").fill(long);
  await button(page, "Add the computer").click();
  await page.getByRole("button", { name: "Start game" }).click();
  const line = tv.locator(".tv-cricket__state", { hasText: "·" });
  await expect(line).toHaveText("Points · Dart 1 of 3");
  for (let i = 0; i < 3; i++) await button(page, "Miss").click();
  await expect(line).toHaveText("Points · Take the darts out");
  await button(page, "Next player").click();
  await expect(tv.getByTestId("current-player")).toHaveText("Computer 40");
  await expect(line).toHaveText("Points · Dart 1 of 3");
  await expect(page.getByTestId("remote-hint")).toHaveText("The computer is throwing. Wait until it's your turn.");
  await expect(line).toHaveText(`Points · Next: ${long}`, ITS_TURN);
  expect(await line.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await noProblems(tv, "who is next in Cricket");
  await shot(tv, "tv-cricket-next");
  await expect(tv.getByTestId("current-player")).toHaveText(long, ITS_TURN);
  await expect(line).toHaveText("Points · Dart 1 of 3");
  // One press goes back past all of its turn.
  await button(page, "Undo").click();
  await expect(line).toHaveText("Points · Take the darts out");
  await ctx.close();
});

test("a remote and a TV through a turn of the computer, with Undo in it and after it", async ({ browser }) => {
  const { ctx, remote, tv, state } = await screens(browser);
  const page = remote!;
  await page.getByLabel("Player 1 name").fill("Ann");
  await button(page, "Add the computer").click();
  await page.getByRole("button", { name: "Start game" }).click();
  const hint = page.getByTestId("remote-hint");
  const name = tv.getByTestId("current-player");
  const its = "The computer is throwing. Wait until it's your turn.";
  const board = page.locator(".remote-board");
  const throwsVisit = async () => {
    for (let i = 0; i < 3; i++) await button(page, "Miss").click();
    await expect(state).toHaveText("Take the darts out");
    await button(page, "Next player").click();
  };
  await throwsVisit();
  await expect(name).toHaveText("Computer 40");
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(hint).toHaveText(its);
  await expect(board).toHaveAttribute("aria-disabled", "true");
  await expect(button(page, "Miss")).toBeDisabled();
  await expect(button(page, "Next player")).toBeDisabled();
  await expect(state).toHaveText("Dart 2 of 3", ITS_TURN);
  await noProblems(page, "the remote in its turn");
  await shot(page, "remote-320");
  await shot(tv, "tv-throws");

  // One press goes back to Ann, whatever the computer threw.
  await button(page, "Undo").click();
  await expect(page.getByText("Back to Ann's turn")).toBeVisible();
  await expect(name).toHaveText("Ann");
  await button(page, "Next player").click();

  await expect(state).toHaveText("Next: Ann", ITS_TURN);
  await shot(tv, "tv-next");
  await expect(name).toHaveText("Ann", ITS_TURN);
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(board).toHaveAttribute("aria-disabled", "false");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("Last visit · Ann")).toBeVisible();
  await shot(page, "remote-last-visit");
  // After its turn as well.
  await button(page, "Undo").click();
  await expect(page.getByText("Back to Ann's turn")).toBeVisible();
  await expect(tv.getByTestId("score-0")).toHaveText("501");
  await expect(name).toHaveText("Ann");
  await ctx.close();
});

test("totals: the pad is off while the computer throws, and one Undo takes back the total", async ({ browser }) => {
  const { ctx, remote, tv } = await screens(browser);
  const page = remote!;
  await page.getByLabel("Player 1 name").fill("Ann");
  await button(page, "Add the computer").click();
  await page.getByRole("button", { name: "Start game" }).click();
  await page.getByRole("radio", { name: "Total" }).click();
  const pad = async () => (await page.getByTestId("total-value").boundingBox())!.y;
  const before = await pad();
  await button(page, "60").click();
  await expect(tv.getByTestId("current-player")).toHaveText("Computer 40");
  await expect(tv.locator(".tv-state")).toHaveText("Dart 2 of 3", ITS_TURN);
  expect(await pad(), "the pad stays in its place").toBeCloseTo(before, 0);
  await expect(button(page, "60")).toBeDisabled();
  await expect(button(page, "Undo")).toBeEnabled();
  await shot(page, "remote-total-320");
  await expect(tv.getByTestId("current-player")).toHaveText("Ann", ITS_TURN);
  await expect(button(page, "60")).toBeEnabled();
  await button(page, "Undo").click();
  await expect(page.getByText("Removed Ann's 60")).toBeVisible();
  await expect(tv.getByTestId("score-0")).toHaveText("501");
  await ctx.close();
});

/** On the board of a remote or a camera phone. */
const tap = async (page: Page, segment: Segment) => {
  const at = await page.locator("svg.k-board").evaluate((svg, { x, y }) => {
    const p = new DOMPoint(x, y).matrixTransform((svg as unknown as SVGGraphicsElement).getScreenCTM()!);
    return { x: p.x, y: p.y };
  }, segmentCenter(segment));
  await page.mouse.click(at.x, at.y);
};
/** Ann needs four turns, and has 60 points at once. The computer at its lowest level is never that quick. */
const CLOSING: Segment[][] = [
  ["T20", "T20", "T19"],
  ["T18", "T17", "T16"],
];
const CRICKET = {
  ...{ kind: "cricket", players: ["Ann", "Computer 20"], mode: "standard", legs: 1 },
  computer: { player: 1, average: 20 },
};
const cricketLine = (tv: Page) => tv.locator(".tv-cricket__state", { hasText: "·" });
/** She won, and its marks per round stand in the table. */
const annWins = async (tv: Page, name: string) => {
  await expect(tv.getByText("Ann wins").first()).toBeVisible(ITS_TURN);
  const table = tv.getByRole("table");
  await expect(table.getByRole("row", { name: /Computer 20/ })).toBeVisible();
  await noProblems(tv, `the result, ${name}`);
  await shot(tv, `tv-cricket-result-${name}`);
};

test("Cricket: a whole match with only a remote, and Undo in each phase of its turn", async ({ browser }) => {
  test.setTimeout(150_000);
  const { ctx, remote, tv, code } = await screens(browser);
  const page = remote!;
  await startShort(tv, code, 0, CRICKET);
  const name = tv.getByTestId("current-player");
  const line = cricketLine(tv);
  const undo = async () => {
    await button(page, "Undo").click();
    await expect(page.getByText("Back to Ann's turn")).toBeVisible();
    await expect(name).toHaveText("Ann");
    await expect(line).toHaveText("Points · Take the darts out");
    await expect(tv.getByTestId("marks-0-20")).toHaveText("Ⓧ");
    await button(page, "Next player").click();
    await expect(name).toHaveText("Computer 20");
  };
  for (const s of CLOSING[0]!) await tap(page, s);
  await button(page, "Next player").click();
  await expect(line).toHaveText("Points · Dart 1 of 3");
  await undo();
  await expect(line).toHaveText("Points · Dart 2 of 3", ITS_TURN);
  await shot(tv, "tv-cricket-throws");
  await noProblems(page, "the remote in its turn in Cricket");
  await shot(page, "remote-cricket-320");
  await undo();
  await expect(line).toHaveText("Points · Next: Ann", ITS_TURN);
  await undo();
  // Its turn is over, and Ann hasn't thrown.
  await expect(name).toHaveText("Ann", ITS_TURN);
  await undo();
  for (const darts of [CLOSING[1]!, ["T15", "DB", "SB"] as Segment[]]) {
    await expect(name).toHaveText("Ann", ITS_TURN);
    for (const s of darts) await tap(page, s);
    if (darts === CLOSING[1]) await button(page, "Next player").click();
  }
  await annWins(tv, "remote");
  await expect(page.getByText("Ann wins").first()).toBeVisible();
  await ctx.close();
});

for (const both of [false, true])
  test(`Cricket: a whole match with a camera phone${both ? " and a remote" : " alone"}, and a dart thrown too early`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await startShort(p.tv, p.code, 0, CRICKET);
    let taps = p.camera;
    if (both) {
      taps = await p.ctx.newPage();
      await taps.setViewportSize({ width: 390, height: 844 });
      await taps.goto(`/r/${p.code}/remote`);
      await expectOpen(taps);
      await p.camera.bringToFront();
    }
    const line = cricketLine(p.tv);
    const name = p.tv.getByTestId("current-player");
    await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
    await p.camera.waitForTimeout(1500);
    for (const visit of CLOSING) {
      await expect(name).toHaveText("Ann", ITS_TURN);
      await p.camera.waitForTimeout(1000);
      for (const s of visit) await tap(taps, s);
      await expect(line).toHaveText("Points · Take the darts out");
      await button(taps, both ? "Next player" : "Darts out").click();
      await expect(p.status).toHaveText("Wait to throw");
      await expect(line).toHaveText("Points · Dart 1 of 3");
      if (visit !== CLOSING[0]) continue;
      await shot(p.camera, `phone-cricket-throws${both ? "-both" : ""}-320x568`);
      // Ann throws too early. It doesn't count, and is asked about in her own turn. Not at once: what the camera sees in its
      // first look after Darts out is old for it.
      await p.camera.waitForTimeout(1500);
      await putDart(p.camera, true);
      await expect(p.status).toHaveText("Dart missing?", ITS_TURN);
      await expect(line).toHaveText("Points · Dart missing? Tap it in");
      await expect(p.tv.getByTestId("marks-0-25")).toHaveText("");
      if (!both) await shot(p.tv, "tv-cricket-missing");
      await putDart(p.camera, false);
      await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
      await expect(name).toHaveText("Ann");
    }
    // The camera sees the rest: the bull, and that the dart comes out. That ends her turn by itself.
    await expect(name).toHaveText("Ann", ITS_TURN);
    await p.camera.waitForTimeout(1000);
    await tap(taps, "T15");
    await expect(line).toHaveText("Points · Dart 2 of 3");
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("marks-0-25")).toHaveText("X", { timeout: 15_000 });
    await putDart(p.camera, false);
    await expect(name).toHaveText("Computer 20", { timeout: 15_000 });
    await expect(name).toHaveText("Ann", ITS_TURN);
    await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
    await p.camera.waitForTimeout(1000);
    await putDart(p.camera, true);
    await annWins(p.tv, both ? "both" : "camera");
    await p.ctx.close();
  });

test("without a remote, the phone starts the next leg after one that the computer won", async ({ browser }) => {
  const { ctx, camera, tv, code } = await screens(browser, { remote: false, tapping: true });
  const page = camera!;
  await startShort(tv, code, 2);
  const says = page.getByTestId("camera-player");
  await expect(says).toHaveText("Ann to throw");
  await button(page, "Darts out").click();
  await expect(says).toHaveText("Wait to throw");
  await expect(page.getByText("The computer throws. Darts don't count now.")).toBeVisible();
  for (const name of ["Miss", "Darts out"]) await expect(button(page, name)).toBeDisabled();
  await shot(page, "tapping-throws-320");
  // Two points left: it goes on until it hits them, and a bust ends its turn.
  while (!(await button(page, "Next leg").isVisible())) {
    if ((await says.textContent()) === "Ann to throw") await button(page, "Darts out").click();
    await page.waitForTimeout(300);
  }
  await expect(says).toHaveText("Leg over");
  await expect(tv.getByTestId("leg-winner")).toHaveText("Computer 100 wins leg 1");
  await expect(tv.getByText("Or press Next leg on the phone.")).toBeVisible();
  await noProblems(page, "after its leg");
  const below = await button(page, "Next leg").evaluate((e) => e.getBoundingClientRect().bottom - innerHeight);
  expect(below, "the button is on the screen").toBeLessThanOrEqual(0);
  await shot(page, "tapping-leg-320");
  await shot(tv, "tv-leg-no-remote");
  // A double tap.
  const at = (await button(page, "Next leg").boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(150);
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  // The computer begins the second leg.
  await expect(tv.getByTestId("leg")).toHaveText(" · Leg 2");
  await expect(says).toHaveText("Wait to throw");
  await ctx.close();
});

test("a double tap on Next leg doesn't end the first turn of the leg", async ({ browser }) => {
  const { ctx, camera, tv, code } = await screens(browser, { remote: false, tapping: true });
  const page = camera!;
  // It throws first and wins, so Ann begins the second leg.
  await startShort(tv, code, 2, { players: ["Computer 100", "Ann"], computer: { player: 0, average: 100 } });
  const says = page.getByTestId("camera-player");
  while (!(await button(page, "Next leg").isVisible())) {
    if ((await says.textContent()) === "Ann to throw") await button(page, "Darts out").click();
    await page.waitForTimeout(300);
  }
  const at = (await button(page, "Next leg").boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(says).toHaveText("Ann to throw");
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(1000);
  await expect(says).toHaveText("Ann to throw");
  await button(page, "Darts out").click();
  await expect(says).toHaveText("Wait to throw");
  await ctx.close();
});

for (const [size, viewport] of Object.entries(SIZES))
  test(`the camera phone waits for the computer, and asks for a dart thrown too early (${size})`, async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const p = await phone(browser, { chose: "model", dart: false, viewport });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await startShort(p.tv, p.code, 501);
    await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
    await p.camera.waitForTimeout(1500);
    for (let i = 0; i < 3; i++) await button(p.camera, "Miss").click();
    await button(p.camera, "Darts out").click();
    await expect(p.status).toHaveText("Wait to throw");
    await expect(p.line).toHaveText("The computer throws. Darts don't count now.");
    await expect(p.camera.locator(".camera-picture")).toHaveClass(/is-neutral/);
    for (const name of ["Miss", "Darts out"]) await expect(button(p.camera, name)).toBeDisabled();
    await p.nameAt();
    await noProblems(p.camera, "its turn");
    await shot(p.camera, `phone-throws-${size}`);
    await putDart(p.camera, true);
    await expect(p.status).toHaveText("Dart missing?", ITS_TURN);
    await expect(p.tv.locator(".tv-state")).toHaveText("Dart missing? Tap it in");
    await expect(p.tv.getByTestId("score-0")).toHaveText("501");
    await shot(p.camera, `phone-early-${size}`);
    // It is taken out again, and that ends nothing.
    await putDart(p.camera, false);
    await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
    await expect(p.tv.getByTestId("current-player")).toHaveText("Ann");
    await p.ctx.close();
  });

test("the camera phone says to take the darts out while the computer waits for them", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await startShort(p.tv, p.code, 501);
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  await p.camera.bringToFront();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(1500);
  await putDart(p.camera, true);
  await expect(p.tv.locator(".tv-state")).toHaveText("Dart 2 of 3", { timeout: 15_000 });
  // Somebody presses Next with the dart still in the board.
  await button(remote, "Next player").click();
  await expect(p.status).toHaveText("Take the darts out");
  await expect(p.line).toHaveText("The computer waits.");
  await expect(p.tv.locator(".tv-state")).toHaveText("Take the darts out");
  await expect(button(p.camera, "Darts out")).toBeEnabled();
  await expect(button(p.camera, "Miss")).toBeDisabled();
  await shot(p.camera, "phone-waits-320x568");
  await p.nameAt();
  await expect(remote.getByTestId("remote-hint")).toHaveText("Take the darts out. Are they out? Press Next player.");
  await putDart(p.camera, false);
  await expect(p.status).toHaveText("Wait to throw", { timeout: 10_000 });
  await p.ctx.close();
});

test("the camera phone has the button for the next leg", async ({ browser }) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await startShort(p.tv, p.code, 2);
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  while (!(await button(p.camera, "Next leg").isVisible())) {
    if (await button(p.camera, "Darts out").isEnabled()) await button(p.camera, "Darts out").click();
    await p.camera.waitForTimeout(300);
  }
  await expect(p.status).toHaveText("Leg over");
  await expect(p.line).toHaveText("Press Next leg to go on.");
  await p.nameAt();
  await noProblems(p.camera, "after its leg");
  await shot(p.camera, "phone-leg-320x568");
  await button(p.camera, "Next leg").click();
  await expect(p.status).toHaveText("Wait to throw");
  await p.ctx.close();
});

test("no training pictures are made in its turn, but the camera log goes on", async ({ browser }) => {
  test.setTimeout(150_000);
  const server = await trainingServer();
  try {
    const p = await trainingPhone(browser, { logs: true });
    await p.remote({
      type: "game.start",
      config: {
        ...{ kind: "x01", players: ["Ann", "Computer 40"], startScore: 501, computer: { player: 1, average: 40 } },
      },
    });
    await p.go();
    // Ann's dart comes by itself. It is taken out, and then somebody throws in the computer's turn.
    await expect.poll(() => p.sent.filter((s) => s.info.turn === 0).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await p.remote({ type: "takeout" });
    const status = p.camera.getByTestId("detector-status");
    await putDart(p.camera, false);
    await expect(status).toHaveText("Wait to throw", { timeout: 15_000 });
    await putDart(p.camera, true);
    await expect(status).toHaveText("Dart missing?", ITS_TURN);
    await p.remote({ type: "game.abandon" });

    type Line = { type: string; turn?: number; what?: string };
    const lines = async () => {
      const { evenings } = (await (await asOwner("GET")).json()) as { evenings: { id: string }[] };
      const file = await (await asOwner("GET", `/evenings/${evenings[0]!.id}/file`)).arrayBuffer();
      return [
        ...Buffer.from(file)
          .toString("utf8")
          .matchAll(/\{"t":\d+,"type":"[^\n]*\}\n/g),
      ].map(([l]) => JSON.parse(l) as Line);
    };
    await expect.poll(async () => (await lines()).at(-1)?.type, { timeout: 15_000 }).toBe("stop");
    const log = await lines();
    const begins = (turn: number) => log.findIndex((l) => l.type === "state" && l.turn === turn);
    const its = log.slice(begins(1), begins(2)).map((l) => l.type);
    expect(begins(2)).toBeGreaterThan(begins(1));
    expect(its.filter((type) => type === "frame").length).toBeGreaterThan(10);
    // The dart that was thrown too early, and what the server said to it.
    for (const type of ["saw", "sent", "answer"]) expect(its).toContain(type);
    expect(p.sent.filter((s) => s.info.turn === 1)).toEqual([]);
    await p.ctx.close();
  } finally {
    await server.stop();
  }
});
