/** Fixing a wrong dart on the remote: tap it, and then what it was, in the row below the board. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { segmentAt, segmentCenter, type Segment } from "@knurl/rules";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { phone } from "./camera-phone";
import { apiRoom, expectOpen, handled } from "./helpers";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fix-${name}.png` });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state} fits`).toBe(true);
};
const HINT = (n: number) => `What was dart ${n}? Press it below, or tap the board. Tap the dart again to cancel.`;
const x01 = (startScore = 501, legs = 1) => ({ kind: "x01", players: ["Ann", "Bob"], startScore, legs });

/** A remote on a page, and another device in the room that throws and says what the game is. */
async function room(browser: Browser, viewport = { width: 390, height: 844 }, config: object = x01()) {
  const ctx = await browser.newContext({ viewport, hasTouch: true });
  const other = await ctx.newPage();
  const code = await apiRoom(other);
  await other.goto("/privacy");
  await other.evaluate(
    async ({ room, protocol }) => {
      const page = window as unknown as { sockets: Record<string, WebSocket>; game?: unknown };
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      page.sockets = { other: ws };
      ws.addEventListener("message", (e) => {
        const m = JSON.parse(String(e.data)) as { type: string; game: unknown };
        if (m.type === "state") page.game = m.game;
      });
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
    },
    { room: code, protocol: PROTOCOL_VERSION },
  );
  const say = (m: object) => handled(other, "other", m);
  await say({ type: "game.start", config });
  const join = async (page: Page) => {
    await page.goto(`/r/${code}/remote`);
    await expectOpen(page);
    await expect(page.getByTestId("remote-player")).toBeVisible();
  };
  const remote = await ctx.newPage();
  await join(remote);
  const throws = async (...darts: (Segment | { x: number; y: number })[]) => {
    for (const d of darts) {
      const at = typeof d === "string" ? { segment: d, ...segmentCenter(d) } : { segment: segmentAt(d.x, d.y), ...d };
      await say({ type: "throw", dart: at });
    }
  };
  /** The darts of each turn of this leg, as the server has them. */
  const turns = () =>
    other.evaluate(() =>
      (window as unknown as { game: { turns: { segment: string }[][] } }).game.turns.map((t) =>
        t.map((d) => d.segment).join(" "),
      ),
    );
  return { ctx, code, remote, say, throws, turns, join };
}
const slot = (page: Page, n: number) =>
  page
    .getByRole("group", { name: /^This visit$/ })
    .getByRole("button")
    .nth(n - 1);
const last = (page: Page, n: number) =>
  page
    .getByRole("group", { name: /^Last visit/ })
    .getByRole("button")
    .nth(n - 1);
const row = (page: Page) => page.getByRole("group", { name: "What it was" });
const answer = (page: Page, name: string) => row(page).getByRole("button", { name, exact: false });
const status = (page: Page) => page.locator(".remote-status");
const hint = (page: Page) => page.getByTestId("remote-hint");
/** On the only board of the page, in the middle of that segment. */
const tap = async (page: Page, segment: Segment) => {
  const at = segmentCenter(segment);
  const point = await page.locator("svg.k-board").evaluate((svg, { x, y }) => {
    const p = new DOMPoint(x, y).matrixTransform((svg as unknown as SVGGraphicsElement).getScreenCTM()!);
    return { x: p.x, y: p.y };
  }, at);
  await page.mouse.click(point.x, point.y);
};
/** 2 mm from the wire between 20 and 5, in the 20. */
const NEAR_5 = { x: -15.9, y: -112.9 };

for (const [name, viewport] of [
  ["390x844", { width: 390, height: 844 }],
  ["320x568", { width: 320, height: 568 }],
] as const)
  test(`two taps put a dart on the right side of the wire, and nothing moves: ${name}`, async ({ browser }) => {
    const g = await room(browser, viewport);
    const { remote } = g;
    await g.throws("T20", NEAR_5);
    await expect(slot(remote, 2)).toContainText("S20");
    const boxes = () =>
      Promise.all([remote.locator(".remote-board"), remote.locator(".remote-actions")].map((l) => l.boundingBox()));
    const before = await boxes();
    await slot(remote, 2).click();
    await expect(hint(remote)).toHaveText(HINT(2));
    // Two lines at most, and all of it.
    expect(await hint(remote).evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
    const buttons = row(remote).getByRole("button");
    // Its text has some room on both sides, on one line or two.
    const beside = await buttons.last().evaluate((e) => {
      const text = document.createRange();
      text.selectNodeContents(e);
      const [all, own] = [e.getBoundingClientRect(), text.getBoundingClientRect()];
      return Math.min(own.left - all.left, all.right - own.right);
    });
    expect(beside).toBeGreaterThanOrEqual(5);
    await expect(buttons).toHaveText(["S5", "T20", "S1", "Miss", "No dart"]);
    await expect(buttons.first()).toHaveAccessibleName("S5, single 5");
    expect(await boxes()).toEqual(before);
    for (const b of await buttons.all()) {
      const box = (await b.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
      expect(await b.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight)).toBe(true);
    }
    await noProblems(remote, "the answers");
    await shot(remote, `answers-${name}`);
    await answer(remote, "S5").click();
    await expect.poll(g.turns).toEqual(["T20 S5"]);
    await expect(status(remote)).toContainText("Dart 2 is S5 now.");
    expect(await boxes()).toEqual(before);
    await expect(remote.getByRole("button", { name: "Next player" })).toBeVisible();
    await shot(remote, `fixed-${name}`);
    await noProblems(remote, "fixed");
    await remote.getByRole("button", { name: "Put back" }).click();
    await expect.poll(g.turns).toEqual(["T20 S20"]);
    // Tapped again: cancelled.
    await slot(remote, 1).click();
    await expect(hint(remote)).toHaveText(HINT(1));
    await slot(remote, 1).click();
    await expect(row(remote)).toHaveCount(0);
    await expect(hint(remote)).toHaveText("Tap where the dart landed");
    // The board is there for anything else.
    await slot(remote, 1).click();
    await tap(remote, "S3");
    await expect.poll(g.turns).toEqual(["S3 S20"]);
    await g.ctx.close();
  });

test("a double tap on an answer changes one dart, and never ends the turn", async ({ browser }) => {
  const g = await room(browser);
  const { remote } = g;
  // On each place of the row, because each has another button under it afterwards.
  for (const n of [0, 2, 3, 4]) {
    await g.say({ type: "game.start", config: x01() });
    await g.throws("T20", "S20", NEAR_5);
    await expect(slot(remote, 1)).toContainText("T20");
    await expect(slot(remote, 3)).toContainText("S20");
    await slot(remote, 1).click();
    const box = (await row(remote).getByRole("button").nth(n).boundingBox())!;
    await remote.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await remote.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(row(remote)).toHaveCount(0);
    await remote.waitForTimeout(900);
    const turns = await g.turns();
    expect(turns, String(n)).toHaveLength(1);
    expect(turns[0]!.endsWith("S20 S20"), `${n}: ${turns[0]}`).toBe(true);
  }
  await g.ctx.close();
});

test("something that was never a dart goes, and the others move up", async ({ browser }) => {
  const g = await room(browser);
  const { remote } = g;
  await g.throws("T20", "S11", "S1");
  await slot(remote, 2).click();
  await answer(remote, "No dart").click();
  await expect.poll(g.turns).toEqual(["T20 S1"]);
  await expect(status(remote)).toContainText("Dart 2 is gone.");
  await expect(slot(remote, 3)).toHaveAccessibleName("Dart 3, next to throw");
  await shot(remote, "gone-390x844");
  await remote.getByRole("button", { name: "Put back" }).click();
  await expect.poll(g.turns).toEqual(["T20 S1 S11"]);
  // In the last visit it is a miss: that turn is over.
  await g.say({ type: "takeout" });
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await last(remote, 1).click();
  await expect(hint(remote)).toHaveText(HINT(1));
  await answer(remote, "No dart").click();
  await expect(status(remote)).toContainText("Dart 1 is a miss now.");
  await expect.poll(g.turns).toEqual(["MISS S1 S11", ""]);
  await g.ctx.close();
});

test("says what busts and wins, asks before darts are lost, and looks for a dart that came too late", async ({
  browser,
}) => {
  const g = await room(browser, { width: 320, height: 568 }, x01(100, 2));
  const { remote } = g;
  await g.throws("T20", { x: 0, y: -158 });
  await slot(remote, 2).click();
  await expect(answer(remote, "D20")).toHaveAccessibleName("D20 Wins, double 20");
  await expect(answer(remote, "D20")).toHaveText("D20 Wins");
  await shot(remote, "wins-320x568");
  await noProblems(remote, "wins");
  await answer(remote, "D20").click();
  await expect(remote.getByRole("button", { name: "Next leg" })).toBeVisible();
  await expect(status(remote)).toContainText("Dart 2 is D20 now.");
  // It wasn't a win after all, and the turn goes on.
  await slot(remote, 2).click();
  await answer(remote, "S20").click();
  await expect(status(remote)).toHaveText("Dart 2 is S20 now. Is there another dart in the board? Tap it.");
  await expect(remote.getByRole("button", { name: "Put back" })).toHaveCount(0);
  await shot(remote, "another-320x568");
  await noProblems(remote, "another dart");

  // With darts after it: the first tap only asks. On the board: the dart has no exact place any more, so D20 isn't one
  // of the likely ones.
  await g.throws("S1");
  await expect(slot(remote, 3)).toContainText("S1");
  await slot(remote, 2).click();
  await tap(remote, "D20");
  await expect(hint(remote)).toHaveText("That's a win, and the darts after it go. Tap D20 again to do that.");
  expect(await g.turns()).toEqual(["T20 S20 S1"]);
  await shot(remote, "asks-320x568");
  await remote.waitForTimeout(600);
  await tap(remote, "D20");
  await expect.poll(g.turns).toEqual(["T20 D20"]);
  await expect(status(remote)).toContainText("Dart 2 is D20 now.");
  await expect(remote.getByRole("button", { name: "Put back" })).toHaveCount(0);

  // The longest text there is: no wrong dart scores more than a T20.
  await g.say({ type: "game.start", config: x01(120) });
  await g.throws("T20", "T20");
  await expect(slot(remote, 2)).toContainText("T20");
  await expect(slot(remote, 3)).not.toContainText("S1");
  const board = await remote.locator(".remote-board").boundingBox();
  await slot(remote, 2).click();
  await tap(remote, "T19");
  await expect(status(remote)).toHaveText("Dart 2 is T19 now. Is there another dart in the board? Tap it.");
  expect(await status(remote).evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  expect(await remote.locator(".remote-board").boundingBox()).toEqual(board);
  await shot(remote, "longest-320x568");
  await g.ctx.close();
});

test("nothing is put back once that would take somebody's dart away", async ({ browser }) => {
  const g = await room(browser, { width: 390, height: 844 }, x01(100, 2));
  const { remote } = g;
  await g.throws("T20", "D20");
  await g.say({ type: "takeout" });
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await last(remote, 2).click();
  await answer(remote, "S20").click();
  await expect(status(remote)).toContainText("Dart 2 is S20 now.");
  const back = remote.getByRole("button", { name: "Put back" });
  await expect(back).toBeVisible();
  // Ann is up again, and her next dart counts while the button is there.
  await g.throws("S3");
  await expect(back).toHaveCount(0, { timeout: 2000 });
  await expect(status(remote)).toContainText("Dart 2 is S20 now.");
  await expect.poll(g.turns).toEqual(["T20 S20 S3"]);
  await g.ctx.close();
});

test("in Total mode the row takes the place of the pad", async ({ browser }) => {
  const g = await room(browser, { width: 320, height: 720 });
  const { remote } = g;
  await g.throws("T20", NEAR_5);
  await g.say({ type: "takeout" });
  await remote.getByRole("radio", { name: "Total" }).click();
  await expect(hint(remote)).toHaveText("Enter the visit's score");
  await last(remote, 2).click();
  await expect(hint(remote)).toHaveText("What was dart 2? Press it below. Tap the dart again to cancel.");
  await noProblems(remote, "Total mode");
  await shot(remote, "total-320x720");
  await answer(remote, "S5").click();
  await expect.poll(g.turns).toEqual(["T20 S5 MISS", ""]);
  await expect(remote.getByRole("button", { name: "Enter" })).toBeVisible();
  await g.ctx.close();
});

/** Another remote, that can be kept from hearing what happens. */
async function deafRemote(browser: Browser, g: Awaited<ReturnType<typeof room>>) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const held: (() => void)[] = [];
  let deaf = false;
  await ctx.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => (deaf ? held.push(() => ws.send(m)) : ws.send(m)));
  });
  const page = await ctx.newPage();
  await g.join(page);
  return {
    ctx,
    page,
    listen: (on: boolean) => {
      deaf = !on;
      if (on) held.splice(0).forEach((send) => send());
    },
  };
}

test("two people at the same dart change it once", async ({ browser }) => {
  const g = await room(browser);
  const { remote } = g;
  await g.throws("T20", NEAR_5, "S1");
  const other = await deafRemote(browser, g);
  await slot(other.page, 2).click();
  await expect(row(other.page)).toBeVisible();
  // The first one takes it out. The other one doesn't know yet, and the dart after it has taken its place.
  other.listen(false);
  await slot(remote, 2).click();
  await answer(remote, "No dart").click();
  await expect.poll(g.turns).toEqual(["T20 S1"]);
  await answer(other.page, "S5").click();
  await other.page.waitForTimeout(300);
  other.listen(true);
  await expect(status(other.page)).toHaveText("The darts changed just now. Tap the wrong one again.");
  await expect(other.page.getByRole("alert")).toHaveCount(0);
  await shot(other.page, "changed-390x844");
  await other.page.setViewportSize({ width: 320, height: 568 });
  await shot(other.page, "changed-320x568");
  await other.page.setViewportSize({ width: 390, height: 844 });
  expect(await g.turns()).toEqual(["T20 S1"]);

  // When it does hear of it in time, the choice goes.
  await g.throws("S5");
  await slot(other.page, 2).click();
  await expect(row(other.page)).toBeVisible();
  await slot(remote, 1).click();
  await answer(remote, "No dart").click();
  await expect.poll(g.turns).toEqual(["S1 S5"]);
  await expect(row(other.page)).toHaveCount(0);
  await expect(status(other.page)).toHaveText("The darts changed just now. Tap the wrong one again.");
  await other.ctx.close();
  await g.ctx.close();
});

test("No dart and Undo that cross a dart of the next player change nothing, and say so", async ({ browser }) => {
  const g = await room(browser, undefined, x01(40, 2));
  const { remote } = g;
  await g.throws("D20");
  await remote.getByRole("button", { name: "Next leg" }).click();
  const other = await deafRemote(browser, g);
  const { page } = other;
  await page.getByRole("group", { name: "Last visit, Ann" }).getByRole("button").first().click();
  other.listen(false);
  await g.throws("S5");
  await answer(page, "No dart").click();
  await page.waitForTimeout(300);
  other.listen(true);
  await expect(status(page)).toHaveText("The darts changed just now. Tap the wrong one again.");
  expect(await g.turns()).toEqual(["S5"]);
  // Now it knows, and asks.
  await page.getByRole("group", { name: "Last visit, Ann" }).getByRole("button").first().click();
  await answer(page, "No dart").click();
  await expect(hint(page)).toHaveText(
    "Then it's no win any more, and the darts after it go. Tap No dart again to do that.",
  );
  expect(await g.turns()).toEqual(["S5"]);
  await page.getByRole("group", { name: "Last visit, Ann" }).getByRole("button").first().click();

  // Right after an answer Undo does nothing: that can be the second half of a double tap.
  await page.waitForTimeout(800);
  other.listen(false);
  await g.throws("S1");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForTimeout(300);
  other.listen(true);
  await expect(status(page)).toHaveText("Not undone. The score changed just now.");
  await shot(page, "undo-refused-390x844");
  expect(await g.turns()).toEqual(["S5 S1"]);
  await page.getByRole("button", { name: "Undo", exact: true }).dblclick();
  await expect.poll(g.turns).toEqual([""]);
  await other.ctx.close();
  await g.ctx.close();
});

/** Another device in the room of a camera phone, that says what the game is. */
async function remoteOf(p: Awaited<ReturnType<typeof phone>>) {
  await p.tv.evaluate(
    async ({ room, protocol }) => {
      const page = window as unknown as { sockets: Record<string, WebSocket>; game?: unknown };
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      page.sockets = { other: ws };
      ws.addEventListener("message", (e) => {
        const m = JSON.parse(String(e.data)) as { type: string; game: unknown };
        if (m.type === "state") page.game = m.game;
      });
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
    },
    { room: p.code, protocol: PROTOCOL_VERSION },
  );
  const say = (m: object) => handled(p.tv, "other", m);
  return {
    say,
    throws: async (...darts: Segment[]) => {
      for (const segment of darts) await say({ type: "throw", dart: { segment, ...segmentCenter(segment) } });
    },
    turns: () =>
      p.tv.evaluate(() =>
        (window as unknown as { game: { turns: { segment: string }[][] } }).game.turns.map((t) =>
          t.map((d) => d.segment).join(" "),
        ),
      ),
  };
}

for (const [name, viewport] of [
  ["390x844", { width: 390, height: 844 }],
  ["320x568", { width: 320, height: 568 }],
  ["568x320", { width: 568, height: 320 }],
  ["844x390", { width: 844, height: 390 }],
] as const)
  test(`on the camera phone, with nobody else's help: ${name}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    const g = await remoteOf(p);
    await g.say({ type: "game.start", config: x01() });
    await g.throws("T20", "S1");
    await expect(slot(p.camera, 2)).toContainText("S1");
    const boxes = () =>
      Promise.all([".remote-board", ".remote-actions", ".camera-slots"].map((l) => p.camera.locator(l).boundingBox()));
    const before = await boxes();
    const upright = viewport.height > viewport.width;
    /** All of it fits beside the picture, and nothing moved. */
    const says = async (status: string, line: string, what: string) => {
      await expect(p.status).toHaveText(status);
      await expect(p.line).toHaveText(line);
      await expect(p.line).toBeVisible({ visible: upright || what === "asks" });
      await p.nameAt();
      expect(await boxes(), what).toEqual(before);
      await noProblems(p.camera, what);
      await shot(p.camera, `camera-${what}-${name}`);
    };
    await slot(p.camera, 2).click();
    await says("Fix dart 2", "Press what it was, or tap the board.", "answers");
    // A double tap on where Darts out comes back.
    const box = (await answer(p.camera, "No dart").boundingBox())!;
    await p.camera.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(g.turns).toEqual(["T20"]);
    await p.camera.waitForTimeout(900);
    expect(await g.turns()).toEqual(["T20"]);
    await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeVisible();

    await g.say({ type: "game.start", config: x01(100) });
    await g.throws("T20", "S20", "S1");
    await expect(slot(p.camera, 3)).toContainText("S1");
    await slot(p.camera, 2).click();
    await tap(p.camera, "D20");
    await says("Tap D20 again", "That's a win, and darts after it go.", "asks");
    expect(await g.turns()).toEqual(["T20 S20 S1"]);
    // The longest one there is.
    const put = (texts: string[]) =>
      p.camera.evaluate(
        (t) =>
          ["detector-status", "counting-line"].map((id, i) => {
            const node = document.querySelector(`[data-testid="${id}"]`)!.firstChild!;
            const before = node.nodeValue!;
            node.nodeValue = t[i]!;
            return before;
          }),
        texts,
      );
    const shown = await put(["Tap No dart again", "Then it's no win, and darts after it go."]);
    await shot(p.camera, `camera-longest-${name}`);
    await p.nameAt();
    expect(await boxes()).toEqual(before);
    await put(shown);

    // Somebody else was first.
    await g.say({ type: "correct", turn: 0, index: 1, dart: { segment: "S5" } });
    await says("Darts changed", "Tap the wrong one again.", "changed");
    // On the board, for anything else.
    await slot(p.camera, 1).click();
    await tap(p.camera, "T19");
    await expect.poll(g.turns).toEqual(["T19 S5 S1"]);
    await slot(p.camera, 1).click();
    await expect(p.status).toHaveText("Fix dart 1");
    // The turn ends: the next tap is a dart of Bob.
    await g.say({ type: "takeout" });
    await expect(p.status).not.toHaveText(/Fix|changed/);
    await p.camera.waitForTimeout(800);
    await tap(p.camera, "S7");
    await expect.poll(g.turns).toEqual(["T19 S5 S1", "S7"]);
    await p.ctx.close();
  });

for (const [name, viewport] of [
  ["320x568", { width: 320, height: 568 }],
  ["568x320", { width: 568, height: 320 }],
] as const)
  test(`the camera phone says who wins when that is somebody else: ${name}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    const g = await remoteOf(p);
    const players = ["Bartholomeus", "Ann", "Cas"];
    await g.say({ type: "game.start", config: { kind: "cricket", players, mode: "cutthroat", legs: 2 } });
    // The first one has closed everything, and wins as soon as Cas has more points.
    const visits: Segment[][] = [
      ...([["T20", "T19", "T18"], ["T17"], ["T17"], ["T16", "T15"], ["S17"], ["T20"]] as Segment[][]),
      ...([["T17", "S20"], ["T16"], ["S1"], ["DB", "SB"]] as Segment[][]),
    ];
    for (const visit of visits) {
      await g.throws(...visit);
      await g.say({ type: "takeout" });
      // No faster than one device may send.
      await p.camera.waitForTimeout(500);
    }
    await g.throws("S5", "S1");
    await expect(slot(p.camera, 2)).toContainText("S1");
    const boxes = () =>
      Promise.all([".remote-board", ".remote-actions", ".camera-slots"].map((l) => p.camera.locator(l).boundingBox()));
    const before = await boxes();
    await slot(p.camera, 1).click();
    await tap(p.camera, "T16");
    await expect(p.status).toHaveText("Tap T16 again");
    await expect(p.line).toHaveText("Bartholome… wins, and darts after it go.");
    await expect(p.line).toBeInViewport({ ratio: 1 });
    // Nothing is cut off, it takes two lines at most, and nothing moved.
    expect(
      await p.line.evaluate((e) => {
        const line = parseFloat(getComputedStyle(e).lineHeight);
        return [e.scrollWidth <= e.clientWidth, Math.round(e.getBoundingClientRect().height / line) <= 2];
      }),
    ).toEqual([true, true]);
    expect(await boxes()).toEqual(before);
    await noProblems(p.camera, "who wins");
    await shot(p.camera, `camera-other-wins-${name}`);
    await p.ctx.close();
  });

for (const model of [true, false])
  test(`the computer's darts can't be tapped on the phone, with the camera: ${model}`, async ({ browser }) => {
    const p = await phone(browser, {
      viewport: { width: 320, height: 568 },
      chose: model ? "model" : "",
      model,
      dart: false,
    });
    if (model) await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    const g = await remoteOf(p);
    const players = ["Ann", "Computer 40"];
    await g.say({ type: "game.start", config: { ...x01(), players, computer: { player: 1, average: 40 } } });
    await g.throws("S1", "S1", "S1");
    await expect(slot(p.camera, 1)).toBeEnabled();
    await g.say({ type: "takeout" });
    // Its first dart is in the score, and its turn goes on.
    await expect.poll(async () => (await g.turns())[1]!.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect(p.camera.getByRole("button", { name: "Miss", exact: true })).toBeDisabled();
    await expect(slot(p.camera, 1)).toBeDisabled();
    await expect(row(p.camera)).toHaveCount(0);
    // Ann's own can be, once she is up again.
    await expect.poll(async () => (await g.turns()).length, { timeout: 20_000 }).toBe(3);
    await g.throws("S5");
    await expect(slot(p.camera, 1)).toBeEnabled();
    await slot(p.camera, 1).click();
    await expect(row(p.camera)).toBeVisible();
    await p.ctx.close();
  });

test("on a phone that people tap, and a choice that nobody finishes goes", async ({ browser }) => {
  const p = await phone(browser, { viewport: { width: 320, height: 568 }, model: false });
  const g = await remoteOf(p);
  await g.say({ type: "game.start", config: x01() });
  await g.throws("T20", "S20");
  const name = p.camera.getByTestId("camera-player");
  await expect(slot(p.camera, 2)).toContainText("S20");
  const board = await p.camera.locator(".remote-board").boundingBox();
  await slot(p.camera, 2).click();
  await expect(name).toHaveText("Fix dart 2");
  await expect(row(p.camera)).toBeVisible();
  expect(await p.camera.locator(".remote-board").boundingBox()).toEqual(board);
  await noProblems(p.camera, "tapping");
  await shot(p.camera, "tapping-320x568");
  await expect(name).toHaveText("Ann to throw", { timeout: 25_000 });
  await tap(p.camera, "S5");
  await expect.poll(g.turns).toEqual(["T20 S20 S5"]);
  await p.ctx.close();
});

for (const [name, viewport] of [
  ["390x844", { width: 390, height: 844 }],
  ["320x568", { width: 320, height: 568 }],
] as const)
  test(`a match that a wrong dart won goes on: ${name}`, async ({ browser }) => {
    const g = await room(browser, viewport, x01(100));
    const { remote } = g;
    await g.throws("T20", "D20");
    const says = remote.getByTestId("not-right");
    await expect(says).toHaveText("Not right? Tap the wrong dart.");
    const rematch = remote.getByRole("button", { name: "Rematch" });
    await last(remote, 2).scrollIntoViewIfNeeded();
    const boxes = () => Promise.all([rematch, last(remote, 2)].map((l) => l.boundingBox()));
    const before = await boxes();
    await shot(remote, `won-${name}`);
    await noProblems(remote, "won");
    await last(remote, 2).click();
    await expect(says).toHaveText("What was dart 2? Press it below. Tap the dart again to cancel.");
    // Nothing that people press moves away under their finger.
    expect(await boxes()).toEqual(before);
    await shot(remote, `won-answers-${name}`);
    await noProblems(remote, "won, with the answers");
    await answer(remote, "S20").dblclick();
    await expect(status(remote)).toHaveText("Dart 2 is S20 now. Is there another dart in the board? Tap it.");
    await remote.waitForTimeout(900);
    expect(await g.turns()).toEqual(["T20 S20"]);

    // Won by hand, and taken back. The second half of the double tap throws nothing.
    await g.throws("D10");
    await expect(says).toBeVisible();
    await remote.getByRole("button", { name: "Undo last dart" }).dblclick();
    await expect(status(remote)).toContainText("Removed D10");
    await remote.waitForTimeout(900);
    expect(await g.turns()).toEqual(["T20 S20"]);
    await remote.getByRole("button", { name: "Put back" }).click();
    await expect(rematch).toBeVisible();

    // A total has no darts to tap.
    await g.say({ type: "game.start", config: x01(100) });
    await g.say({ type: "visit", visit: { total: 100, darts: 2 } });
    await expect(says).toHaveText("Not right?");
    await remote.getByRole("button", { name: "Undo last visit" }).click();
    await expect(status(remote)).toContainText("Removed Ann's 100");
    await g.ctx.close();
  });

for (const [name, viewport] of [
  ["320x568", { width: 320, height: 568 }],
  ["568x320", { width: 568, height: 320 }],
] as const)
  test(`and also on the camera phone: ${name}`, async ({ browser }) => {
    const p = await phone(browser, { viewport, chose: "model", dart: false });
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    const g = await remoteOf(p);
    await g.say({ type: "game.start", config: x01(100) });
    await g.throws("T20", "D20");
    const says = p.camera.getByTestId("not-right");
    await expect(says).toHaveText("Not right? Tap the wrong dart.");
    await last(p.camera, 2).scrollIntoViewIfNeeded();
    await noProblems(p.camera, "won");
    await shot(p.camera, `camera-won-${name}`);
    await last(p.camera, 2).click();
    // It scrolls by itself, so that all of the answers can be seen.
    await expect(answer(p.camera, "No dart")).toBeInViewport({ ratio: 1 });
    await expect(says).toBeInViewport({ ratio: 1 });
    // Below each other, as wide as the text, and each button with room for what stands on it.
    const block = p.camera.locator(".not-right");
    const lefts = await block
      .locator(":scope > *")
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().left));
    expect(new Set(lefts).size).toBe(1);
    for (const b of await block.getByRole("button").all()) {
      expect(await b.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      const { width, height } = (await b.boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(48);
      // Beside the large picture on the smallest phone there are 248 px for five.
      expect(width).toBeGreaterThanOrEqual(43);
    }
    const none = (await answer(p.camera, "No dart").boundingBox())!;
    expect(none.y + none.height).toBeLessThanOrEqual(viewport.height - 7.5);
    await shot(p.camera, `camera-won-answers-${name}`);
    await noProblems(p.camera, "won, with the answers");
    await answer(p.camera, "S20").click();
    await expect.poll(g.turns).toEqual(["T20 S20"]);
    await expect(p.camera.getByRole("button", { name: "Darts out" })).toBeVisible();
    await p.ctx.close();
  });

test("on a short screen the last visit comes when somebody asks for it", async ({ browser }) => {
  const g = await room(browser, { width: 320, height: 568 });
  const { remote } = g;
  const back = remote.getByRole("button", { name: "Last visit", exact: true });
  await expect(back).toBeDisabled();
  await g.throws("T20", NEAR_5, "S1");
  await g.say({ type: "takeout" });
  await g.throws("S7");
  await expect(slot(remote, 1)).toContainText("S7");
  const boxes = () =>
    Promise.all(
      [".k-slots:visible", ".remote-board", ".remote-actions", ".remote-more"].map((l) =>
        remote.locator(l).boundingBox(),
      ),
    );
  const before = await boxes();
  // All in one row.
  expect(before[3]!.height).toBeLessThanOrEqual(48);
  await back.click();
  await expect(hint(remote)).toHaveText("Ann's last visit. Tap the wrong dart, or Last visit to go back.");
  expect(await hint(remote).evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  await expect(last(remote, 1)).toContainText("T20");
  // A dart of Bob can't be added by mistake, but his turn can end.
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "true");
  await expect(remote.getByRole("button", { name: "Miss", exact: true })).toBeDisabled();
  await expect(remote.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await expect(remote.getByRole("button", { name: "Next player" })).toBeEnabled();
  await tap(remote, "S3");
  await remote.waitForTimeout(300);
  expect(await g.turns()).toEqual(["T20 S20 S1", "S7"]);
  await remote.getByText("Type a dart").click();
  await expect(remote.getByLabel("Type a dart")).toBeDisabled();
  await remote.getByText("Type a dart").click();
  expect(await boxes()).toEqual(before);
  await noProblems(remote, "looking back");
  await shot(remote, "last-visit-320x568");
  // Pressed again.
  await back.click();
  await expect(slot(remote, 1)).toContainText("S7");
  await expect(hint(remote)).toHaveText("Tap where the dart landed");

  // After a correction it goes back by itself.
  await back.click();
  await last(remote, 2).click();
  await expect(hint(remote)).toHaveText(HINT(2));
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "false");
  await shot(remote, "last-visit-answers-320x568");
  await answer(remote, "S5").click();
  await expect.poll(g.turns).toEqual(["T20 S5 S1", "S7"]);
  await expect(slot(remote, 1)).toContainText("S7");

  // The next dart ends it too, but not while somebody is at one of those darts.
  await back.click();
  await expect(last(remote, 1)).toBeVisible();
  await g.throws("S3");
  await expect(slot(remote, 2)).toContainText("S3");
  await back.click();
  await last(remote, 3).click();
  await g.throws("S4");
  await expect.poll(g.turns).toEqual(["T20 S5 S1", "S7 S3 S4"]);
  await expect(last(remote, 3)).toContainText("Changing");
  await answer(remote, "Miss").click();
  await expect.poll(g.turns).toEqual(["T20 S5 MISS", "S7 S3 S4"]);
  await expect(slot(remote, 3)).toContainText("S4");

  // Where the last visit has its own row, there is no button.
  await remote.setViewportSize({ width: 320, height: 720 });
  await expect(back).toHaveCount(0);
  await g.ctx.close();
});

test("a wrong dart can be fixed while the computer throws, and its own can't", async ({ browser }) => {
  const players = ["Ann", "Computer 40"];
  const g = await room(
    browser,
    { width: 320, height: 568 },
    { ...x01(), players, computer: { player: 1, average: 40 } },
  );
  const { remote } = g;
  await g.throws("T20", NEAR_5, "S1");
  await g.say({ type: "takeout" });
  const thrown = async () => (await g.turns())[1]!.split(" ").filter(Boolean).length;
  await expect.poll(thrown, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(slot(remote, 1)).toBeDisabled();
  // Its darts go on coming, and Ann's stay in the slots.
  await remote.getByRole("button", { name: "Last visit", exact: true }).click();
  await expect(last(remote, 2)).toContainText("S20");
  await last(remote, 2).click();
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "false");
  await shot(remote, "computer-320x568");
  await noProblems(remote, "while the computer throws");
  await answer(remote, "S5").click();
  await expect.poll(async () => (await g.turns())[0]).toBe("T20 S5 S1");
  // It goes on with its turn, and then Ann is up again.
  await expect.poll(async () => (await g.turns()).length, { timeout: 20_000 }).toBe(3);
  expect(await thrown()).toBe(3);
  await g.ctx.close();
});

test("after a match that the computer won, nobody can fix its darts", async ({ browser }) => {
  test.setTimeout(180_000);
  const p = await phone(browser, { viewport: { width: 320, height: 568 }, chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const remote = await p.ctx.newPage();
  await remote.setViewportSize({ width: 320, height: 568 });
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  const g = await remoteOf(p);
  const players = ["Ann", "Computer 100"];
  await g.say({ type: "game.start", config: { ...x01(40), players, computer: { player: 1, average: 100 } } });
  const now = () =>
    p.tv.evaluate(() => {
      const { summary } = (window as unknown as { game: { summary: { finished: boolean; currentPlayer: number } } })
        .game;
      return summary.finished ? "over" : summary.currentPlayer === 0 ? "Ann" : "computer";
    });
  // Ann misses everything until it hits its double.
  while ((await now()) !== "over") {
    if ((await now()) === "Ann") {
      await g.throws("MISS", "MISS", "MISS");
      await g.say({ type: "takeout" });
    }
    await expect.poll(now, { timeout: 30_000 }).not.toBe("computer");
  }
  const says = remote.getByTestId("not-right");
  await expect(says).toHaveText("Not right?");
  await expect(remote.locator(".not-right").getByRole("button")).toHaveText(["Back to Ann's turn"]);
  await says.scrollIntoViewIfNeeded();
  await noProblems(remote, "the computer won");
  await shot(remote, "computer-won-320x568");
  await expect(p.camera.getByTestId("winner")).toContainText("Computer 100");
  await expect(p.camera.locator(".not-right")).toHaveCount(0);
  await shot(p.camera, "camera-computer-won-320x568");
  await remote.getByRole("button", { name: "Back to Ann's turn" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
  await p.ctx.close();
});
