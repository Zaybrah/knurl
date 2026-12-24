/** What the screens say with two or more cameras. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { phone, SIZES } from "./camera-phone";
import { apiRoom, expectOpen } from "./helpers";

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
  return (i: number, m: object) =>
    tv.evaluate(([k, text]) => (window as unknown as { sockets: WebSocket[] }).sockets[k]!.send(text), [
      i,
      JSON.stringify(m),
    ] as const);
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

test("a fourth dart: everyone is asked to check, and a correction ends it", async ({ browser }) => {
  test.slow();
  const p = await phone(browser, { viewport: SIZES["320x568"], chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  const say = await devices(p.tv, p.code, ["camera", "camera", "remote"]);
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
      await p.tv.waitForTimeout(1200);
    }
    nth++;
    await sees(0, "S2");
  };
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
  await expect(p.line).toHaveText("Wrong? Use a remote.");
  expect(await p.nameAt()).toBe(name);
  await shot(p.camera, "check-camera-320");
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
  await expect(hint).toHaveText("Last visit: the cameras saw a 4th dart. Tap a wrong one to fix it.");
  await fits();
  await shot(remote, "check-remote-after-320");
  // Where it isn't, there is nothing to tap.
  await remote.setViewportSize({ width: 320, height: 568 });
  await expect(remote.getByText("Last visit ·", { exact: false })).toBeHidden();
  await expect(hint).toHaveText("Tap where the dart landed");
  await remote.setViewportSize({ width: 320, height: 720 });
  const { violations } = await new AxeBuilder({ page: remote }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await remote
    .getByRole("group", { name: /^Last visit/ })
    .getByRole("button")
    .nth(2)
    .click();
  await expect(hint).toHaveText("Tap where dart 3 really landed, or tap it again to cancel");
  await remote.getByRole("button", { name: "Miss" }).click();
  await expect(hint).toHaveText("Tap where the dart landed");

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
