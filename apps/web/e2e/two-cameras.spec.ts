/** What the screens say with two or more cameras. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { phone, SIZES } from "./camera-phone";
import { apiRoom } from "./helpers";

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
