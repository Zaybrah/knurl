/** What the screens say with two or more cameras. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { apiRoom, expectOpen, handled } from "./helpers";

const TV_SIZES = [
  [1920, 1080],
  [1280, 720],
  [1024, 576],
] as const;
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/two-${name}.png` });
};

/** Devices in the TV's room that say what the test tells them to. */
async function devices(tv: Page, room: string, roles: ("camera" | "remote")[]) {
  await tv.evaluate(
    async ([code, all]) => {
      const sockets = [];
      for (const role of all) {
        const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
        await new Promise((r) => (ws.onopen = r));
        const joined = new Promise((r) => (ws.onmessage = r));
        ws.send(JSON.stringify({ type: "hello", protocol: 4, room: code, role }));
        await joined;
        sockets.push(ws);
      }
      Object.assign(window, { sockets });
    },
    [room, roles] as const,
  );
  return (i: number, m: object) => handled(tv, i, m);
}
const status = (what: string, pictures = false) => ({
  type: "camera.status",
  status: what,
  ...(pictures && { pictures }),
});

test("the TV says during a game that a camera can't see the board, after 10 seconds", async ({ page: tv }) => {
  test.slow();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const say = await devices(tv, code, ["camera", "camera", "remote"]);
  for (const i of [0, 1]) await say(i, status("watching"));
  const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, legs: 3 };
  await say(2, { type: "game.start", config });
  const camera = tv.getByTestId("device-camera");
  const beside = tv.getByTestId("device-lost");
  const label = tv.getByTestId("game-label");
  await expect(camera).toHaveText("2 cameras");
  await expect(tv.getByTestId("round")).toBeVisible();

  /** Nothing in the bar is cut short or off the screen; only the game label may be. */
  const fits = async (name: string) => {
    for (const [width, height] of TV_SIZES) {
      await tv.setViewportSize({ width, height });
      const cut = await tv
        .locator(".tv-bar .row > *:not([data-testid=game-label])")
        .evaluateAll((all) =>
          all
            .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth)
            .map((e) => e.textContent),
        );
      expect(cut, `${name} at ${width}`).toEqual([]);
      if (width === 1280) await shot(tv, `bar-${name}`);
    }
    const { violations } = await new AxeBuilder({ page: tv }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  };

  // Someone who takes the darts out stands in front of it for a moment.
  await say(0, status("no-board"));
  await tv.waitForTimeout(8000);
  await expect(camera).toHaveText("2 cameras");
  await expect(camera).toHaveText("1 of 2 cameras can't see the board", { timeout: 4000 });
  await expect(camera.locator("svg")).toBeVisible();
  await expect(camera.locator(".dot")).toHaveCount(0);
  await expect(label).toHaveText("501 · Double out · First to 3 legs · Leg 1");
  await fits("one-lost");
  // An error at once, and back at once.
  await say(1, status("error"));
  await expect(camera).toHaveText("No camera sees the board", { timeout: 2000 });
  await say(1, status("watching", true));
  await expect(camera).toHaveText("1 of 2 cameras saves pictures");
  await expect(beside).toHaveText("1 of 2 can't see the board");
  await expect(label).toHaveCount(0);
  await fits("one-lost-pictures");
  await say(0, status("watching"));
  await expect(beside).toHaveCount(0);
  await expect(label).toBeVisible();
});

test("a camera page says under its settings that another camera counts too", async ({ browser }) => {
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const line = p.camera.getByTestId("others-count");
  const say = await devices(p.tv, p.code, ["camera", "camera"]);
  await p.camera.getByText("Camera settings").click();
  // They only tap.
  await expect(line).toHaveCount(0);
  await say(0, status("watching"));
  await expect(line).toHaveText("Another camera counts too. Each dart counts once.");
  await line.scrollIntoViewIfNeeded();
  await shot(p.camera, "settings-320");
  await say(1, status("watching"));
  await expect(line).toHaveText("2 other cameras count too. Each dart counts once.");
  await p.camera.getByText("Camera settings").click();
  await expect(line).toBeHidden();
  await p.ctx.close();
});

const DARTS = {
  T20: [0, -102],
  D20: [0, -165],
  D3: [0, 165],
  S11: [-130, 0],
  S2: [60, 100],
} as const;
type Segment = keyof typeof DARTS;

/** Two cameras that see darts, and a remote (the third device). */
async function twoCameras(tv: Page, code: string) {
  const say = await devices(tv, code, ["camera", "camera", "remote"]);
  let visit = 0;
  let nth = 0;
  const view = (i: number) => ({ id: `cam-${i}`, visit });
  const watching = () => Promise.all([0, 1].map((i) => say(i, { ...status("watching"), view: `cam-${i}` })));
  const sees = async (i: number, segment: Segment) => {
    const [x, y] = DARTS[segment];
    const dart = { segment, x, y, confidence: 0.9 };
    await say(i, { type: "throw", source: "knurl-onnx", dart, view: { ...view(i), dart: nth } });
  };
  const takeOut = async () => {
    for (const i of [0, 1]) await say(i, { type: "takeout", view: view(i) });
    visit++;
    nth = 0;
  };
  /** Both see these darts, and then one of them another. More than a second apart, or a dart waits for the other camera. */
  const four = async (config: object, ...darts: Segment[]) => {
    if (nth > 0) await takeOut();
    await say(2, { type: "game.start", config });
    for (const dart of darts) {
      await watching();
      nth++;
      for (const i of [0, 1]) await sees(i, dart);
      await tv.waitForTimeout(1200);
    }
    nth++;
    await sees(0, "S2");
  };
  /** One dart that both see. */
  const both = async (segment: Segment) => {
    nth++;
    for (const i of [0, 1]) await sees(i, segment);
  };
  return { say, four, takeOut, both };
}

test("a fourth dart: everyone is asked to check, and a correction ends it", async ({ browser }) => {
  test.slow();
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  const { say, four, takeOut } = await twoCameras(p.tv, p.code);
  const state = p.tv.locator(".tv-state");
  const hint = remote.getByTestId("remote-hint");
  const LONG = "Bartholomeus van den Ber";
  const x01 = (startScore: number, legs = 1) => ({ kind: "x01", players: [LONG, "Bob"], startScore, legs });

  await say(2, { type: "game.start", config: x01(501) });
  await expect(hint).toHaveText("Tap where the dart landed");
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  const name = await p.nameAt();
  let board = await remote.locator(".remote-board").boundingBox();
  await four(x01(501), "T20", "D3", "S11");
  await expect(state).toHaveText("Check the darts first");
  for (const [width, height] of TV_SIZES) {
    await p.tv.setViewportSize({ width, height });
    const { right, cut } = await state.evaluate((e) => ({
      right: e.closest("section")!.getBoundingClientRect().right - e.getBoundingClientRect().right,
      cut: e.scrollWidth > e.clientWidth + 1,
    }));
    expect([right >= 0, cut], `${width}`).toEqual([true, false]);
  }
  await p.tv.setViewportSize({ width: 1280, height: 720 });
  await shot(p.tv, "check-tv-long-name");
  await expect(p.status).toHaveText("Check the darts first");
  await expect(p.line).toHaveText("Wrong one? Tap it.");
  expect(await p.nameAt()).toBe(name);
  await shot(p.camera, "check-camera-320");
  await p.camera.setViewportSize(SIZES["390x844"]);
  await p.nameAt();
  await shot(p.camera, "check-camera-390");
  await p.camera.setViewportSize(SIZES["320x568"]);
  await expect(hint).toHaveText("The cameras saw a 4th dart. Tap a wrong one to fix it.");
  /** All of the text is there, and the board didn't move. */
  const fits = async () => {
    expect(await hint.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
    expect(await remote.locator(".remote-board").boundingBox()).toEqual(board);
  };
  await fits();
  await shot(remote, "check-remote-320");

  // The turn still ends by itself. Taller, so that the last visit is on the remote too.
  await remote.setViewportSize({ width: 320, height: 720 });
  board = await remote.locator(".remote-board").boundingBox();
  await takeOut();
  await expect(state).toHaveText("Dart 1 of 3");
  await expect(p.status).not.toHaveText("Check the darts first");
  await expect(hint).toHaveText(`${LONG}'s darts: the cameras saw a 4th. Tap a wrong one to fix it.`);
  await fits();
  await shot(remote, "check-remote-after-320");
  const { violations } = await new AxeBuilder({ page: remote }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await remote
    .getByRole("group", { name: /^Last visit/ })
    .getByRole("button")
    .nth(2)
    .click();
  await expect(hint).toHaveText("What was dart 3? Press it below, or tap the board. Tap the dart again to cancel.");
  await remote.getByRole("button", { name: "Miss" }).click();
  await expect(remote.locator(".remote-status")).toContainText("Dart 3 is a miss now.");
  await expect(hint).toHaveText("Tap where the dart landed", { timeout: 10_000 });

  // A bust: the word at the bottom stays.
  await four(x01(107), "T20", "D3", "D20");
  await expect(state).toHaveText("Check the darts first");
  await expect(state).not.toHaveClass(/is-bad/);
  await expect(p.tv.locator(".tv-bust")).toHaveText("Bust");
  await four(x01(106, 2), "T20", "D3", "D20");
  await expect(state).toHaveText("Leg 1 won · Check the darts first");
  await shot(p.tv, "check-tv-leg");
  await expect(hint).toHaveText("The cameras saw a 4th dart. Tap a wrong one to fix it.");
  for (const [kind, players] of [
    ["cricket", ["Ann", "Bob"]],
    ["cricket", ["Ann", "Bob", "Cas"]],
    ["clock", ["Ann"]],
  ] as const) {
    await four({ kind, players }, "T20", "D3", "S11");
    await expect(p.tv.getByText("Check the darts first")).toHaveCount(1);
  }
  await p.ctx.close();
});

test("on a small remote the last visit takes the empty slots, and a correction never touches the next player", async ({
  browser,
}) => {
  test.slow();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const { say, four, takeOut, both } = await twoCameras(tv, code);
  await tv.evaluate(() => {
    const page = window as unknown as { sockets: WebSocket[]; game?: unknown };
    page.sockets[2]!.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; game: unknown };
      if (m.type === "state") page.game = m.game;
    });
  });
  /** The darts of every turn, as the server has them. */
  const turns = () =>
    tv.evaluate(() =>
      (window as unknown as { game: { turns: { segment: string }[][] } }).game.turns.map((t) =>
        t.map((d) => d.segment).join(" "),
      ),
    );
  const remote = await ctx.newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  const hint = remote.getByTestId("remote-hint");
  const last = remote.getByRole("group", { name: "Last visit, Ann" });
  const now = remote.getByRole("group", { name: "This visit" });
  const miss = remote.getByRole("button", { name: "Miss", exact: true });
  const WARNING = "Ann's darts: the cameras saw a 4th. Tap a wrong one to fix it.";
  const x01 = { kind: "x01", players: ["Ann", "Bob"], startScore: 501 };
  const afterTurn = async () => {
    await four(x01, "T20", "D3", "S11");
    // What the last correction did can still stand there, for 5 seconds.
    await expect(hint).toHaveText("The cameras saw a 4th dart. Tap a wrong one to fix it.", { timeout: 10_000 });
    await takeOut();
    await expect(hint).toHaveText(WARNING);
  };
  const pick = async (n: number) => {
    await last
      .getByRole("button")
      .nth(n - 1)
      .click();
    await expect(hint).toHaveText(
      `What was dart ${n}? Press it below, or tap the board. Tap the dart again to cancel.`,
    );
  };

  await four(x01, "T20", "D3", "S11");
  await expect(now.getByRole("button")).toHaveCount(3);
  // Whether the darts are out comes first: without an answer the game doesn't go on.
  const state = tv.locator(".tv-state");
  await expect(state).toHaveText("Check the darts first");
  for (const asksDartsOut of [true, false]) {
    for (const i of [0, 1]) await say(i, { ...status("watching"), view: `cam-${i}`, asksDartsOut });
    await expect(state).toHaveText(asksDartsOut ? "Darts out? Press Next" : "Check the darts first");
    await expect(hint).toHaveText(
      asksDartsOut
        ? "Visit done. Darts out, then Next player"
        : "The cameras saw a 4th dart. Tap a wrong one to fix it.",
    );
  }
  const boxes = () =>
    Promise.all([remote.locator(".k-slots:visible"), remote.locator(".remote-board")].map((l) => l.boundingBox()));
  const before = await boxes();
  await takeOut();
  await expect(hint).toHaveText(WARNING);
  await expect(last).toHaveText(/T20.*D3.*S11/);
  await expect(now).toHaveCount(0);
  await expect(last.locator(".is-now")).toHaveCount(0);
  expect(await boxes()).toEqual(before);
  await shot(remote, "check-remote-after-568");
  const { violations } = await new AxeBuilder({ page: remote }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  // A correction ends it.
  await pick(3);
  await miss.click();
  await expect.poll(turns).toEqual(["T20 D3 MISS", ""]);
  await expect(now).toBeVisible();
  await expect(last).toHaveCount(0);
  await expect(hint).toHaveText("Tap where the dart landed", { timeout: 10_000 });

  // Nothing is picked: the next player's first dart, as always.
  await afterTurn();
  await miss.click();
  await expect.poll(turns).toEqual(["T20 D3 S11", "MISS"]);
  await expect(now).toHaveText(/MISS|Miss/);

  // The next player's first dart comes in while one of the last visit is picked.
  for (const next of [() => both("D20"), () => say(2, { type: "throw", dart: { segment: "D20" } })]) {
    await afterTurn();
    await pick(1);
    await next();
    await expect.poll(turns).toEqual(["T20 D3 S11", "D20"]);
    await remote.waitForTimeout(300);
    await expect(last.getByRole("button", { pressed: true })).toHaveText(/T20/);
    await miss.click();
    await expect.poll(turns).toEqual(["MISS D3 S11", "D20"]);
    await expect(now).toHaveText(/D20/);
  }

  // Also when their whole turn goes by.
  await afterTurn();
  await pick(2);
  for (const segment of ["S1", "S5", "S3"]) await say(2, { type: "throw", dart: { segment } });
  await say(2, { type: "takeout" });
  await expect.poll(turns).toEqual(["T20 D3 S11", "S1 S5 S3", ""]);
  await expect(last.getByRole("button", { pressed: true })).toHaveText(/D3/);
  await miss.click();
  await expect.poll(turns).toEqual(["T20 MISS S11", "S1 S5 S3", ""]);

  // Picked, and then not: the slots are the next player's again.
  await afterTurn();
  await pick(1);
  await say(2, { type: "throw", dart: { segment: "D20" } });
  await expect.poll(turns).toEqual(["T20 D3 S11", "D20"]);
  await last.getByRole("button").first().click();
  await expect(now).toHaveText(/D20/);

  // A tap that was meant for the last visit, just after the next player's dart took its place.
  await afterTurn();
  const tapped = remote.evaluate(
    () =>
      new Promise<string>((done) => {
        const look = () => {
          const slots = document.querySelector<HTMLElement>('.k-slots[aria-label="This visit"]');
          if (!slots) return requestAnimationFrame(look);
          slots.querySelector("button")!.click();
          done(slots.textContent);
        };
        look();
      }),
  );
  await say(2, { type: "throw", dart: { segment: "D20" } });
  expect(await tapped).toContain("D20");
  await remote.waitForTimeout(800);
  await expect(hint).toHaveText("Tap where the dart landed");
  await now.getByRole("button").first().click();
  await expect(hint).toHaveText("What was dart 1? Press it below, or tap the board. Tap the dart again to cancel.");

  // Not in Total mode, and not where the last visit has its own row.
  await afterTurn();
  await remote.setViewportSize({ width: 320, height: 720 });
  await expect(now).toBeVisible();
  await expect(last).toHaveCount(1);
  await remote.setViewportSize({ width: 320, height: 568 });
  await expect(now).toHaveCount(0);
  await remote.getByRole("radio", { name: "Total" }).click();
  await expect(hint).toHaveText("Enter the visit's score");
  await expect(remote.locator(".k-slots:visible")).toHaveCount(0);
  await ctx.close();
});

test("a phone that starts in the middle of a turn asks nobody to tap while another camera counts", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  const say = await devices(p.tv, p.code, ["camera"]);
  /** It repeats this, as a camera page does. */
  const other = async (what: string) => {
    await say(0, status(what));
    await p.tv.evaluate(
      (text) => {
        const w = window as unknown as { sockets: WebSocket[]; repeats?: ReturnType<typeof setInterval> };
        clearInterval(w.repeats);
        w.repeats = setInterval(() => w.sockets[0]!.send(text), 2000);
      },
      JSON.stringify(status(what)),
    );
  };
  const state = p.tv.locator(".tv-state");
  // With the dart still in the board, and with it out.
  for (const [dart, alone, onTv] of [
    ["in", "Tap this turn", "Dart 2 of 3"],
    ["out", "Finish this turn", "Finish this turn on the phone"],
  ] as const) {
    await other("watching");
    await p.camera.evaluate((d) => sessionStorage.setItem("e2e.dart", d), dart);
    await p.camera.reload();
    await expect(p.status).toHaveText("Not counting yet", { timeout: 30_000 });
    await expect(p.line).toHaveText("Another camera counts.");
    await expect(state).toHaveText("Dart 2 of 3");
    await shot(p.camera, `another-counts-${dart}-320`);
    // Somebody is in front of the board.
    await other("no-board");
    await p.camera.waitForTimeout(6000);
    await expect(p.status).toHaveText("Not counting yet");
    await expect(state).toHaveText("Dart 2 of 3");
    await expect(p.status).toHaveText(alone, { timeout: 8000 });
    await expect(state).toHaveText(onTv);
  }
  await p.ctx.close();
});
