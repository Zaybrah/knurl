/** The camera isn't sure which number is the 20, so it doesn't count and people are asked. SHOTS=<folder> */
import { expect, test, type Browser, type Locator } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen, handled } from "./helpers";
import { room } from "./tv-room";

const QUESTION = "Which number is between the blue lines?";
const ADVICE =
  /^Another number, or none to read\? Put the phone straight, with the real 20 at the top of the picture\./;
const bottom = async (of: Locator) => {
  const { y, height } = (await of.boundingBox())!;
  return y + height;
};

/** A phone on which the check doesn't agree (see drawn-dart.ts). */
async function start(
  browser: Browser,
  { viewport = SIZES["320x568"], close = false, only }: Parameters<typeof phone>[1] = {},
) {
  const p = await phone(browser, { chose: "model", dart: false, viewport, close, ...(only && { only }) });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.ctx.addInitScript(() =>
    Object.assign(window, { doubtsTwenty: sessionStorage.getItem("e2e.doubts") === "yes" }),
  );
  /** From now on, or from the next time the page loads. */
  const doubts = (on: boolean) =>
    p.camera.evaluate((d) => {
      sessionStorage.setItem("e2e.doubts", d ? "yes" : "no");
      Object.assign(window, { doubtsTwenty: d });
    }, on);
  const reload = async () => {
    await doubts(true);
    await p.camera.reload();
    await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  };
  const shot = async (name: string) => {
    if (process.env.SHOTS)
      await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-${name}.png`, fullPage: true });
  };
  return {
    ...{ ...p, doubts, reload, shot },
    twenty: p.camera.getByRole("button", { name: "20", exact: true }),
    /** Reads the number, and presses "20". */
    readsTwenty: async () => {
      await p.camera.waitForTimeout(800);
      await p.camera.getByRole("button", { name: "20", exact: true }).click();
    },
    another: p.camera.getByRole("button", { name: "Another number" }),
    question: p.camera.getByTestId("the-20-question"),
    /** The status, which is a button during a game. */
    press: p.camera.getByRole("button", { name: "Check the 20" }),
    block: p.camera.getByTestId("is-this-the-20"),
    summary: p.camera.locator("[data-testid=camera-settings] > summary"),
    advice: p.camera.getByText(ADVICE),
    /** The "20" of the drawn board. */
    label: p.camera.locator(".camera-picture text", { hasText: /^20$/ }),
  };
}

for (const [width, height, picture] of [
  [320, 568, 200],
  [390, 664, 264],
] as const)
  test(`keeps both answers in view while the camera is slower: ${width}x${height}`, async ({ browser }) => {
    const p = await start(browser, { viewport: { width, height } });
    // As after the browser closed the page twice (see openNote.ts).
    await p.ctx.addInitScript(() => {
      const now = Date.now();
      localStorage.setItem("knurl.cameraLost", JSON.stringify({ times: [now], row: 2, until: now + 3_600_000 }));
    });
    await p.reload();
    await expect(p.camera.locator(".camera-model")).toHaveAttribute("data-slower", "true");
    expect(await p.camera.locator(".camera-picture").boundingBox()).toMatchObject({ width: picture, height: picture });
    for (const answer of [p.twenty, p.another]) await expect(answer).toBeInViewport({ ratio: 1 });
    await p.shot(`slower-${width}x${height}`);
    await p.ctx.close();
  });

test("without a game it asks which number it is, and goes on by itself or after an answer", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser);
  await p.reload();
  await expect(p.question).toHaveText(`The camera isn't counting yet. ${QUESTION}`);
  await expect(p.counts).toHaveCount(0);
  await expect(p.press).toHaveCount(0);
  // Two equal answers, and people don't have to scroll for them.
  const boxes = [(await p.twenty.boundingBox())!, (await p.another.boundingBox())!] as const;
  expect(boxes[1].width / boxes[0].width).toBeCloseTo(1.6, 1);
  expect(boxes.map((b) => Math.round(b.height))).toEqual([48, 48]);
  expect(boxes[0].y).toBe(boxes[1].y);
  expect(await p.camera.evaluate(() => scrollY)).toBe(0);
  expect(await bottom(p.twenty), "the answers on a screen of 568 px").toBeLessThanOrEqual(568);
  // The picture shows which number it is about.
  const picture = p.camera.locator(".camera-picture");
  expect(await picture.boundingBox()).toMatchObject({ width: 200, height: 200 });
  await expect(picture).toHaveAttribute("data-dimmed", "false");
  await expect(picture).toHaveClass(/is-bad/);
  await expect(p.camera.getByTestId("camera-lines")).toHaveAttribute("data-visible", "true");
  await expect(p.label).toHaveCount(0);
  await expect(p.camera.getByText("Experimental: check every turn.")).toHaveCount(0);
  await expect(p.tv.getByText("Not counting yet. Check the phone.")).toBeVisible();
  // The enlarged part is live, as wide as the page, and shows the board's edge: black, with the wall above it.
  const part = p.block.getByRole("img", { name: "The part of the board that the camera takes for the 20" });
  expect(await part.boundingBox()).toMatchObject({ width: 288, height: 120 });
  const colours = () =>
    part.locator("canvas").evaluate((c: HTMLCanvasElement) =>
      [0.1, 0.9].map((y) => [
        ...c
          .getContext("2d")!
          .getImageData(c.width / 2, c.height * y, 1, 1)
          .data.slice(0, 3),
      ]),
    );
  await expect.poll(async () => Math.max(...(await colours())[1]!)).toBeLessThan(200);
  expect(await colours()).not.toContainEqual([0, 0, 0, 0]);
  await noProblems(p.camera, "asks without a game");
  await p.shot("aiming-320");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-aiming-screen-320.png` });

  // It leads to the advice, and changes nothing.
  await p.another.click();
  await expect(p.advice).toBeFocused();
  await expect(p.advice).toBeInViewport({ ratio: 1 });
  await expect(p.advice).toContainText("Is it 20 now? Press 20.");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-another-320.png` });
  await p.camera.waitForTimeout(1500);
  await expect(p.status).toHaveText("Check the 20");
  await expect(p.question).toBeVisible();

  // Somebody read another number, so it doesn't matter that the check agrees now.
  await p.doubts(false);
  await p.camera.waitForTimeout(6000);
  await expect(p.status).toHaveText("Check the 20");
  // The phone was moved: nobody has to press anything.
  await p.farther();
  await expect(p.status).toHaveText("Board found", { timeout: 8000 });
  await expect(p.block).toHaveCount(0);
  await expect(p.label).toHaveCount(1);
  expect((await picture.boundingBox())!.width).toBeGreaterThan(200);
  await expect(p.tv.getByText("Counts darts once a game starts")).toBeVisible();

  // What someone says goes before what the check finds.
  await p.reload();
  await p.readsTwenty();
  await expect(p.status).toHaveText("Board found");
  await expect(p.status).toBeInViewport();
  await p.camera.waitForTimeout(4000);
  await expect(p.status).toHaveText("Board found");
  await p.ctx.close();
});

test("during a game no dart counts until someone says that it is the 20, and people finish that turn", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await start(browser);
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.reload();
  await expect(p.line).toHaveText("Press here. Until then, tap your darts.");
  await expect(p.summary).toHaveText("Check the 20");
  await expect(p.block).toBeHidden();
  await expect(p.camera.locator(".camera-picture")).toHaveAttribute("data-dimmed", "false");
  await expect(p.camera.getByTestId("camera-lines")).toHaveAttribute("data-visible", "true");
  await p.shot("game-320");
  // Not at once: someone may be putting it straight.
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Camera");
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Check the camera phone", { timeout: 15_000 });

  await putDart(p.camera, true);
  await p.camera.waitForTimeout(2500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  // Someone taps it in, and says that the 20 is right. The dart in the board doesn't count a second time.
  await p.camera.getByRole("button", { name: "Miss" }).click();
  // The line is part of what people press. Nothing opened by itself.
  await expect(p.block).toBeHidden();
  const line = (await p.line.boundingBox())!;
  const status = (await p.press.boundingBox())!;
  expect(line.y + line.height - status.y).toBeGreaterThanOrEqual(48);
  await p.camera.mouse.click(line.x + 20, line.y + line.height - 4);
  await expect(p.question).toHaveText(QUESTION);
  await expect(p.question).toBeFocused();
  for (const part of [p.question, p.twenty, p.another]) await expect(part).toBeInViewport({ ratio: 1 });
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-game-pressed-320.png` });
  await p.another.click();
  await expect(p.advice).toBeFocused();
  await expect(p.advice).toBeInViewport({ ratio: 1 });
  await noProblems(p.camera, "asks during a game");
  await p.shot("game-open-320");
  await p.question.scrollIntoViewIfNeeded();
  await p.readsTwenty();
  await expect(p.block).toHaveCount(0);
  await expect(p.summary).toHaveText("Camera settings");
  await expect(p.camera.getByTestId("camera-settings")).not.toHaveAttribute("open", /.*/);
  await expect(p.status).toHaveText("Finish this turn", { timeout: 8000 });
  await expect(p.status).toBeInViewport();
  await expect(p.line).toHaveText("Tap the rest, then press Darts out.");
  const state = p.tv.locator(".tv-state");
  await expect(state).toHaveText("Finish this turn on the phone");
  await noProblems(p.camera, "people finish the turn");
  await p.shot("finish-320");
  await p.camera.waitForTimeout(1500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Camera");
  // The camera doesn't end the turn, and counts nothing in it. After a press the next player's dart counts.
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(4000);
  await putDart(p.camera, true);
  await p.camera.waitForTimeout(2500);
  await expect(state).toHaveText("Finish this turn on the phone");
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(3500);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await p.ctx.close();
});

test("during a game a press that nobody meant doesn't answer, and the status comes back when the phone is straight", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await start(browser);
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.reload();
  const settings = p.camera.getByTestId("camera-settings");
  const isOpen = () => settings.evaluate((d: HTMLDetailsElement) => d.open);
  /** Two taps in a row, the first on the status. */
  const twice = async () => {
    await p.camera.evaluate(() => {
      const press = (name: string) =>
        [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click();
      press("Check the 20");
      press("20");
      setTimeout(() => press("20"), 200);
    });
    await p.camera.waitForTimeout(600);
    await expect(p.status).toHaveText("Check the 20");
    await expect(p.question).toBeVisible();
    expect(await isOpen()).toBe(true);
  };
  await twice();
  // Also when the row was open already, further down.
  await p.camera.evaluate(() => scrollTo(0, 0));
  await p.camera.waitForTimeout(800);
  await twice();

  // Someone follows the advice. The board is out of view for a while, and the advice stays where it is.
  await p.another.click();
  await expect(p.advice).toBeFocused();
  const { y } = (await p.advice.boundingBox())!;
  await p.see(false);
  await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
  await expect(p.advice).toBeInViewport({ ratio: 1 });
  expect((await p.advice.boundingBox())!.y).toBeCloseTo(y, 0);
  for (const part of [p.question, p.twenty, p.another]) await expect(part).toBeHidden();
  await p.see(true);
  await expect(p.question).toBeVisible({ timeout: 8000 });
  // They have moved the phone.
  await p.doubts(false);
  await p.farther();
  // Now it counts, and that is what people see.
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  expect(await isOpen()).toBe(false);
  await expect(p.summary).toBeFocused();
  await expect(p.status).toBeInViewport({ ratio: 1 });
  await expect(p.camera.getByRole("button", { name: "Miss" })).toBeInViewport({ ratio: 1 });

  // Someone who opened the settings goes on with them.
  await p.reload();
  await p.summary.click();
  await expect(p.question).toBeVisible();
  await p.doubts(false);
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await p.camera.waitForTimeout(500);
  expect(await isOpen()).toBe(true);
  await p.ctx.close();
});

test("asks whose board it is when ours is gone and there is one in another place, and counts nothing there before", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const p = await start(browser, { only: "ours" });
  const ours = p.camera.getByRole("button", { name: "Ours", exact: true });
  const another = p.camera.getByRole("button", { name: "Another board" });
  const press = p.camera.getByRole("button", { name: "Whose board?" });
  // Somebody is in front of ours, and the neighbours' board hangs in the middle. They throw.
  const lost = async () => {
    const from = Date.now();
    await p.shows("theirs");
    await expect(p.status).toHaveText("Whose board?", { timeout: 20_000 });
    expect(Date.now() - from).toBeGreaterThan(9000);
  };

  // Without a game people are aiming the phone, so it asks nothing.
  await p.shows("theirs");
  for (let i = 0; i < 12; i++) {
    await p.camera.waitForTimeout(1000);
    await expect(p.status).not.toHaveText("Whose board?");
  }
  await expect(p.status).toHaveText("Board found");
  await p.shows("ours");
  await p.camera.waitForTimeout(4000);

  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 20_000 });
  // Also before a dart has counted: it was sure of ours when the game began.
  await lost();
  await p.shows("ours");
  await expect(p.status).toHaveText("Counting darts", { timeout: 5000 });
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451", { timeout: 10_000 });

  await lost();
  await expect(p.line).toHaveText("Press here. Until then, tap your darts.");
  await expect(p.summary).toHaveText("Whose board?");
  await p.camera.waitForTimeout(2500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await p.shot("whose-320");
  await press.click();
  await expect(p.question).toHaveText("The camera lost your board and found one in another place. Whose is this?");
  await expect(p.question).toBeFocused();
  for (const part of [p.question, ours, another]) await expect(part).toBeInViewport({ ratio: 1 });
  await expect(p.camera.getByText("Look closely: it decides every score.")).toBeVisible();
  await expect(p.block.getByRole("img", { name: "The camera's picture" })).toBeInViewport({ ratio: 1 });
  await noProblems(p.camera, "whose board");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-whose-pressed-320.png` });
  await another.click();
  await expect(p.camera.getByTestId("the-20-advice")).toBeFocused();
  await expect(p.camera.getByTestId("the-20-advice")).toContainText("Another board? Someone may be in front of yours.");

  // Ours is back: nobody has to press anything.
  await p.shows("ours");
  await expect(p.status).toHaveText("Counting darts", { timeout: 5000 });
  await expect(p.camera.getByTestId("camera-settings")).not.toHaveAttribute("open", /.*/);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");

  // Now somebody really moved the phone, and turned it a little. "Ours" doesn't say which number is the 20.
  await lost();
  await press.click();
  await p.doubts(true);
  await p.camera.waitForTimeout(800);
  const top = p.tv.getByTestId("device-camera");
  await expect(top).toHaveText("Check the camera phone", { timeout: 15_000 });
  await ours.click();
  // The answer worked, and now it checks the 20 there.
  await expect(p.status).toHaveText("Starting", { timeout: 1000 });
  await expect(p.line).toHaveText("Darts don't count yet. Tap them below.");
  await expect(p.summary).toHaveText("Camera settings");
  await p.shot("whose-answered-320");
  await expect(top).not.toHaveText("Check the camera phone", { timeout: 1000 });
  await expect(p.status).toHaveText("Check the 20", { timeout: 8000 });
  await p.press.click();
  await p.readsTwenty();
  await expect(p.status).toHaveText("Finish this turn", { timeout: 8000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  // From the next turn on the camera counts there.
  await putDart(p.camera, false);
  await p.camera.waitForTimeout(3500);
  await p.camera.getByRole("button", { name: "Darts out" }).click();
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
  await p.ctx.close();
});

test("asks whose board it is when it follows another one as the next game begins", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser, { only: "ours" });
  await p.tv.evaluate(async (code) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room: code, role: "remote" }));
    Object.assign(window, { ws });
  }, p.code);
  const game = (startScore: number) =>
    p.tv.evaluate(
      (config) => (window as unknown as { ws: WebSocket }).ws.send(JSON.stringify({ type: "game.start", config })),
      { kind: "x01", players: ["Ann"], startScore },
    );
  await game(50);
  await expect(p.status).toHaveText("Counting darts", { timeout: 20_000 });
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.camera.getByText("Darts don't count until the next game.")).toBeVisible({ timeout: 10_000 });

  // Ann takes her dart out, and the camera finds the neighbours' board. Somebody else starts the next game already.
  await putDart(p.camera, false);
  await p.shows("theirs");
  for (let i = 0; i < 4; i++) {
    await p.camera.waitForTimeout(1000);
    await expect(p.status).not.toHaveText("Whose board?");
  }
  await game(501);
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.status).toHaveText("Whose board?", { timeout: 15_000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");

  // She steps aside. Nobody has to press anything, and her own darts count.
  await putDart(p.camera, false);
  await p.shows("ours");
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await p.camera.waitForTimeout(1500);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451", { timeout: 10_000 });
  await p.ctx.close();
});

test("in landscape the answers are in view too, and the status leads to them", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser, { viewport: { width: 844, height: 390 } });
  const screen = async (name: string) => {
    if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-${name}.png` });
  };
  await p.reload();
  await expect(p.question).toHaveText(`The camera isn't counting yet. ${QUESTION}`);
  for (const [width, height] of [
    [667, 375],
    [932, 430],
    [844, 390],
  ] as const) {
    await p.camera.setViewportSize({ width, height });
    for (const part of [p.question, p.twenty, p.another])
      await expect(part, `${width} x ${height}`).toBeInViewport({ ratio: 1 });
    expect(await p.camera.evaluate(() => scrollY)).toBe(0);
  }
  await noProblems(p.camera, "asks in landscape");
  await screen("aiming-844");
  await p.doubts(false);
  await expect(p.status).toHaveText("Board found", { timeout: 8000 });
  await p.start();
  await p.reload();
  await expect(p.line).toBeHidden();
  await expect(p.block).toBeHidden();
  await screen("game-844");
  // At least 48 px high, also without a line below it.
  const { x, y } = (await p.press.boundingBox())!;
  await p.camera.mouse.click(x + 10, y + 46);
  await expect(p.question).toBeFocused();
  for (const part of [p.question, p.twenty, p.another]) await expect(part).toBeInViewport({ ratio: 1 });
  await noProblems(p.camera, "asks during a game in landscape");
  await screen("game-open-844");
  await p.readsTwenty();
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await expect(p.status).toBeInViewport();
  await p.ctx.close();
});

test("asks nothing that nobody can read when the numbers aren't in the picture", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser, { close: true });
  await p.reload();
  await expect(p.question).toHaveText(
    "The camera isn't counting yet. The numbers aren't in the picture: move the phone back a little.",
  );
  for (const part of [p.twenty, p.another, p.camera.getByText("Look closely")]) await expect(part).toBeHidden();
  await expect(p.advice).toBeVisible();
  await expect(p.advice).not.toContainText("Press 20");
  await noProblems(p.camera, "numbers out of the picture");
  await p.shot("no-numbers-320");
  await p.ctx.close();
});

test("the TV and the remote say that people finish the turn when the camera leaves it to them", async ({
  page: tv,
}) => {
  const { start, hand, code } = await room(tv);
  const camera = (m: object) => handled(tv, "camera", { type: "camera.status", ...m });
  const shot = async (page: typeof tv, name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/the-20-${name}.png` });
  };
  const state = tv.locator(".tv-state");
  /** As long as a name can be. */
  const LONG = "Bartholomeus van den Ber";
  const fits = async (text: string, name: string) => {
    await expect(state).toHaveText(text);
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [1024, 576],
    ] as const) {
      await tv.setViewportSize({ width, height });
      const at = await state.evaluate((e) => ({
        room: e.parentElement!.getBoundingClientRect().right - e.getBoundingClientRect().right,
        cut: e.scrollWidth > e.clientWidth + 1,
        lines: e.getClientRects().length,
      }));
      expect([at.room >= -0.5, at.cut, at.lines], `${name} at ${width}`).toEqual([true, false, 1]);
      if (width === 1280) await shot(tv, name);
    }
  };
  await start({ kind: "x01", players: [LONG, "Bob"], startScore: 501 }, "T20");
  await camera({ status: "starting", leavesTurn: 0 });
  await fits("Finish this turn on the phone", "finish-tv");
  const remote = await tv.context().newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await fits("Tap the rest, then press Next", "finish-tv-remote");
  const hint = remote.getByTestId("remote-hint");
  const FINISH = "The camera isn't counting this turn. Tap the rest, then press Next player.";
  await expect(hint).toHaveText(FINISH);
  expect(await hint.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  await noProblems(remote, "the remote says that the camera isn't counting this turn");
  await shot(remote, "finish-remote-320");
  // Also with the turn full, when somebody still has to press.
  for (const segment of ["S5", "D3"]) await hand({ type: "throw", dart: { segment } });
  await expect(state).toHaveText("Tap the rest, then press Next");
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(hint).toHaveText("Tap where the dart landed");
});
