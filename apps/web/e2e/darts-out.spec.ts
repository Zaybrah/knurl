/** A camera that isn't sure whether the darts are out asks it, and the TV and the remote pass it on. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { phone } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { apiRoom, expectOpen, handled } from "./helpers";

const TV_SIZES = [
  [1920, 1080],
  [1280, 720],
  [1024, 576],
] as const;
/** As long as a name can be. */
const LONG = "Bartholomeus van den Ber";
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/out-${name}.png` });
};
const noProblems = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
};

/** A TV in a new room, and a camera that says what the test tells it to. The TV itself starts games and taps darts. */
async function room(tv: Page) {
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await tv.evaluate(async (name) => {
    const open = async (role: string) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room: name, role }));
      return ws;
    };
    const sockets = { camera: await open("camera"), hand: await open("scoreboard") };
    const page = { sockets, game: { id: "", turn: 0, darts: 0 } };
    sockets.hand.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as {
        type: string;
        game?: { id: string; summary: { turnIndex: number }; turns: unknown[][] };
      };
      if (m.type !== "state" || !m.game) return;
      page.game = { id: m.game.id, turn: m.game.summary.turnIndex, darts: m.game.turns.at(-1)!.length };
    });
    Object.assign(window, page);
    Object.defineProperty(window, "game", { get: () => page.game });
  }, code);
  const hand = (m: object) => handled(tv, "hand", m);
  const now = () =>
    tv.evaluate(() => (window as unknown as { game: { id: string; turn: number; darts: number } }).game);
  return {
    code,
    hand,
    start: async (config: object, ...darts: string[]) => {
      const { id } = await now();
      await hand({ type: "game.start", config });
      await expect.poll(async () => (await now()).id).not.toBe(id);
      for (const segment of darts) await hand({ type: "throw", dart: { segment } });
      await expect.poll(async () => (await now()).darts).toBe(darts.length);
    },
    ask: async (on = true) => {
      const says = (more: object) => ({ type: "camera.status", status: "watching", ...more });
      // First that it no longer asks about what was there before.
      for (const more of on ? [{}, { asksDartsOut: true }] : [{}]) await handled(tv, "camera", says(more));
      // It repeats that, as the camera page does: in a room as busy as this one the first can be left for later.
      await tv.evaluate(
        (text) => {
          const w = window as unknown as { sockets: { camera: WebSocket }; repeats?: ReturnType<typeof setInterval> };
          clearInterval(w.repeats);
          w.repeats = setInterval(() => w.sockets.camera.send(text), 1000);
        },
        JSON.stringify(says(on ? { asksDartsOut: true } : {})),
      );
    },
  };
}
const x01 = { kind: "x01", players: [LONG, "Bob"], startScore: 501 };

test("the TV asks whether the darts are out, in the place of what to do", async ({ page: tv }) => {
  const { start, ask, hand, code } = await room(tv);
  const state = tv.locator(".tv-state");
  /** All of it is there, beside a long name too. */
  const fits = async (text: string, name: string) => {
    await expect(state).toHaveText(text);
    for (const [width, height] of TV_SIZES) {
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
  await start(x01, "T20", "S5", "D3");
  await expect(state).toHaveText("Take the darts out");
  await ask();
  await fits("Darts out? Press it on the phone", "tv-no-remote");
  await noProblems(tv);
  // With a remote, that is where to press.
  const remote = await tv.context().newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await fits("Darts out? Press Next", "tv-three-darts");
  await hand({ type: "takeout" });
  await expect(state).toHaveText("Dart 1 of 3");

  // Before the third dart, and after a bust: only the word beside the name changes.
  await start(x01, "T20");
  await ask();
  await expect(state).toHaveText("Darts out? Press Next");
  await ask(false);
  await expect(state).toHaveText("Dart 2 of 3");
  await start({ ...x01, startScore: 61 }, "T20");
  await expect(state).toHaveText("Bust");
  await ask();
  await expect(state).toHaveText("Darts out? Press Next");
  await expect(state).not.toHaveClass(/is-bad/);
  await expect(tv.locator(".tv-bust")).toHaveText("Bust");
  // A won leg has its own button.
  await start({ ...x01, startScore: 60, outMode: "straight", legs: 2 }, "T20");
  await ask();
  await tv.waitForTimeout(300);
  await expect(state).toHaveText("Leg 1 won");

  await remote.close();
  const colour = (name: string) =>
    tv.evaluate((v) => {
      const e = document.body.appendChild(document.createElement("i"));
      e.style.color = `var(${v})`;
      const { color } = getComputedStyle(e);
      e.remove();
      return color;
    }, name);
  const [brass, muted] = [await colour("--k-brass"), await colour("--k-ink-muted")];
  for (const [name, config] of [
    ["cricket-2", { kind: "cricket", players: [LONG, LONG] }],
    ["cricket-3", { kind: "cricket", players: [LONG, "Bob", "Cas"] }],
    ["clock", { kind: "clock", players: [LONG] }],
  ] as const) {
    await start(config, "S20", "S5", "S1");
    // Beside "Points" only what asks people to do something stands out.
    if (name === "cricket-2") await expect(tv.getByText("Take the darts out")).toHaveCSS("color", muted);
    await ask();
    const text = tv.getByText("Darts out? Press it on the phone");
    await expect(text).toHaveCount(1);
    await expect(text).toHaveCSS("color", brass);
    if (name === "cricket-2") {
      const line = tv.locator(".tv-label", { has: text });
      await expect(line).toHaveText("Points · Darts out? Press it on the phone");
      await expect(line).toHaveCSS("color", muted);
    }
    for (const [width, height] of TV_SIZES) {
      await tv.setViewportSize({ width, height });
      const inside = await text.evaluate((e) => {
        const box = e.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && e.scrollWidth <= e.clientWidth + 1;
      });
      expect(inside, `${name} at ${width}`).toBe(true);
      expect(await tv.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
      if (width === 1280) await shot(tv, `tv-${name}`);
    }
  }
});

test("the remote asks it with one or two darts, and it goes at once when someone taps", async ({ page: tv }) => {
  const { start, ask, code } = await room(tv);
  const remote = await tv.context().newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  const hint = remote.getByTestId("remote-hint");
  const ASKS = "Darts out? Press Next player. If not, throw on.";
  await start(x01, "T20");
  await expect(hint).toHaveText("Tap where the dart landed");
  const board = await remote.locator(".remote-board").boundingBox();
  await ask();
  await expect(hint).toHaveText(ASKS);
  expect(await hint.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  expect(await remote.locator(".remote-board").boundingBox()).toEqual(board);
  await noProblems(remote);
  await shot(remote, "remote-320");
  // The answer is on its way, however slow the connection is.
  await remote.evaluate(() => (WebSocket.prototype.send = () => {}));
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(hint).not.toHaveText(ASKS, { timeout: 1000 });
  await remote.reload();
  await expectOpen(remote);
  await expect(hint).toHaveText(ASKS);
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(hint).toHaveText("Tap where the dart landed");

  await start(x01, "T20", "S5", "D3");
  await ask();
  await expect(tv.getByText("Darts out? Press Next")).toBeVisible();
  await expect(hint).toHaveText("Visit done. Darts out, then Next player");
});

test("a camera page that loses sight of a weak dart asks it on the TV, in every turn again", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, confidence: 0.4 });
  const state = p.tv.locator(".tv-state");
  const ASKS = "Darts out? Press it on the phone";
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  for (const player of [0, 1]) {
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId(`score-${player}`)).toHaveText("451");
    await putDart(p.camera, false);
    await expect(p.status).toHaveText("Darts out?", { timeout: 10_000 });
    await expect(state).toHaveText(ASKS, { timeout: 2000 });
    // It was there all the time.
    await putDart(p.camera, true);
    await expect(state).toHaveText("Dart 2 of 3", { timeout: 2000 });
    await putDart(p.camera, false);
    await expect(state).toHaveText(ASKS, { timeout: 10_000 });
    await p.camera.getByRole("button", { name: "Darts out" }).click();
    await expect(state).toHaveText("Dart 1 of 3");
    // The board has to be empty for a while before a dart in the same place is a new one.
    await p.camera.waitForTimeout(3500);
    await expect(state).toHaveText("Dart 1 of 3");
  }
  await p.ctx.close();
});

test("a camera page that doubts doesn't hold up another camera that sees the darts come out", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await phone(browser, { chose: "model", dart: false, confidence: 0.4 });
  const state = p.tv.locator(".tv-state");
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(state).toHaveText("Dart 1 of 3");
  // The other camera, which sees every dart well.
  await p.tv.evaluate(async (room) => {
    const camera = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (camera.onopen = r));
    camera.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera" }));
    Object.assign(window, { sockets: { camera } });
  }, p.code);
  const other = (m: object) => handled(p.tv, "camera", m);
  for (const visit of [0, 1]) {
    const view = { id: "other", visit };
    const watches = { type: "camera.status", status: "watching", view: "other" };
    await other(watches);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId(`score-${visit}`)).toHaveText("451");
    const dart = { segment: "DB", x: 0, y: 0, confidence: 0.9 };
    await other({ type: "throw", source: "knurl-onnx", dart, view: { ...view, dart: 1 } });
    await expect(state).toHaveText("Dart 2 of 3");
    // Long enough for the page to have told its last news, so that only the doubt itself has to be quick.
    await p.camera.waitForTimeout(1500);
    await other(watches);
    await putDart(p.camera, false);
    // Before the page doubts, and after.
    if (visit === 1) await p.camera.waitForTimeout(1200);
    await other({ type: "takeout", view });
    await expect(state).toHaveText("Dart 1 of 3", { timeout: 2000 });
    // The next player's dart in the same place is theirs, and counts once.
    await p.camera.waitForTimeout(3500);
  }
  await expect(p.tv.getByTestId("score-0")).toHaveText("451");
  await expect(p.tv.getByTestId("score-1")).toHaveText("451");
  await p.ctx.close();
});
