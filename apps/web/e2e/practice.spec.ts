import { parseSegment, segmentCenter, suggestCheckout } from "@knurl/rules";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
};

/** Taps a segment's centre on the remote's board, or Miss. */
async function tap(page: Page, segment: string) {
  if (segment === "MISS") return page.getByRole("button", { name: "Miss", exact: true }).click();
  const board = page.locator("svg.k-board");
  const { x, y } = segmentCenter(parseSegment(segment));
  const point = await board.evaluate(
    (svg, [bx, by]) => {
      const m = (svg as unknown as SVGGraphicsElement).getScreenCTM()!;
      return { x: m.a * bx! + m.c * by! + m.e, y: m.b * bx! + m.d * by! + m.f };
    },
    [x, y],
  );
  await page.mouse.click(point.x, point.y);
}

async function room(browser: Browser) {
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phoneCtx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  return { tv, remote, close: () => Promise.all([tvCtx.close(), phoneCtx.close()]) };
}

async function start(
  remote: Page,
  practice: "Around the clock" | "Bob's 27" | "Checkouts" | "121" | "Weakest doubles" | "Halve it" | "Shanghai",
  players: string[],
  ...settings: string[]
) {
  await remote.getByRole("radio", { name: "Practice" }).click();
  await remote.getByRole("radio", { name: practice }).click();
  for (const name of settings) await remote.getByRole("radio", { name, exact: true }).click();
  await remote.getByLabel("Player 1 name").fill(players[0]!);
  if (players[1]) await remote.getByLabel("Player 2 name").fill(players[1]);
  else await remote.getByRole("button", { name: "Remove player 2" }).click();
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText(players[0]!);
}

const next = (remote: Page) => remote.getByRole("button", { name: "Next player" }).click();

test("Around the Clock: the target is the big number, each hit moves it on, and the bull ends it", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Around the clock", ["Ann"]);
  await expect(tv.getByTestId("score-0")).toHaveText("1");
  // A miss doesn't move it; a hit on any segment of the number does.
  for (const s of ["S1", "MISS", "T2"]) await tap(remote, s);
  await next(remote);
  // The big number is what to throw at; progress is under it. The Aim box is Bob's 27's.
  await expect(tv.getByTestId("score-0")).toHaveText("3");
  await expect(tv.getByText("2 of 21 hit")).toBeVisible();
  await expect(tv.getByTestId("aim")).toHaveCount(0);
  await expect(remote.getByRole("img", { name: "Ann, aim at 3, 2 of 21 hit" })).toHaveText("3");
  await expect(remote.getByTestId("remote-progress")).toContainText("2 of 21 hit");
  await expect(remote.getByTestId("aim")).toHaveCount(0);
  await shot(tv, "clock-tv");
  await shot(remote, "clock-remote");
  // 3 to 20, then the bull: 19 more hits.
  const rest = [...Array.from({ length: 18 }, (_, i) => `S${i + 3}`), "SB"];
  for (let i = 0; i < rest.length; i++) {
    await tap(remote, rest[i]!);
    if (i % 3 === 2 && i < rest.length - 1) await next(remote);
    if (i === 17) {
      await expect(tv.getByTestId("score-0")).toHaveText("Bull");
      expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
      await shot(tv, "clock-tv-bull");
    }
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann went round in 22 darts");
  await expect(remote.getByText(/Ann 20 of 22 darts hit/)).not.toBeVisible();
  await expect(remote.getByText(/Ann 21 of 22 darts hit/)).toBeVisible();
  await expect(tv.getByTestId("winner")).toHaveText("Ann went round in 22 darts");
  // The longest result fits on one line on the TV, uncut.
  const what = tv.locator(".tv-won .game-result__what");
  expect(await what.evaluate((el) => el.scrollWidth > el.clientWidth + 0.5)).toBe(false);
  expect(
    await what.evaluate((el) => el.getBoundingClientRect().height < parseFloat(getComputedStyle(el).fontSize) * 1.6),
  ).toBe(true);
  await expect(tv.getByTestId("hits-0")).toHaveText("21");
  await shot(tv, "clock-tv-end");
  await close();
});

test("Bob's 27: hits add the double, a round without one takes it off, and play moves past a player who is out", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Bob's 27", ["Ann", "Bob"]);
  await expect(remote.getByRole("button", { name: "Fewer legs" })).toHaveCount(0);
  await expect(tv.getByTestId("aim")).toHaveText("D1");
  // Ann misses D1 to D5 (27 - 2 - 4 - 6 - 8 - 10 = -3: out); Bob hits each once.
  for (let r = 1; r <= 5; r++) {
    for (let d = 0; d < 3; d++) await tap(remote, "MISS");
    await next(remote);
    await tap(remote, `D${r}`);
    await tap(remote, "MISS");
    await tap(remote, "MISS");
    if (r === 1) {
      await expect(tv.getByTestId("score-0")).toHaveText("25");
      await expect(tv.getByTestId("score-1")).toHaveText("29");
    }
    await next(remote);
  }
  // Ann is out: her turn passes by itself, and Bob is up again.
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await expect(tv.getByTestId("current-player")).toHaveText("Bob");
  const rail = tv.getByRole("complementary", { name: "Other players" });
  await expect(rail).toContainText("Out");
  // Her score is dimmed, so the rail shows at a glance who is still in.
  await expect(rail.getByTestId("score-0").locator(".k-score")).toHaveClass(/is-out/);
  await expect(remote.getByTestId("aim")).toHaveText("D6");
  // 27 + 2 + 4 + 6 + 8 + 10
  await expect(tv.getByTestId("score-1")).toHaveText("57");
  await shot(tv, "bobs-tv");
  await close();
});

test("Bob's 27: a shared top score is a tie", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Bob's 27", ["Ann", "Bob"]);
  // Both miss D1 to D5: out on -3 together.
  for (let v = 0; v < 10; v++) {
    for (let d = 0; d < 3; d++) await tap(remote, "MISS");
    if (v < 9) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann and Bob tie on -3");
  await expect(tv.getByTestId("winner")).toHaveText("Ann and Bob tie on -3");
  await remote.getByRole("link", { name: "Past games in this room" }).click();
  await expect(remote.getByText("Ann and Bob tied on -3")).toBeVisible();
  await close();
});

test("Bob's 27 alone ends when the player is out, with the score", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Bob's 27", ["Ann"]);
  for (let r = 1; r <= 5; r++) {
    for (let d = 0; d < 3; d++) await tap(remote, "MISS");
    if (r < 5) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann scored -3");
  await expect(tv.getByTestId("winner")).toHaveText("Ann scored -3");
  await close();
});

/**
 * The finish the phone shows for finish `n` (its own state, which the taps go to), and the route the rules
 * engine suggests for it. Waits for the phone to be on that finish first: after Next, the old one shows
 * until the server's state arrives, and over a real network that can take a moment.
 */
async function finishOn(remote: Page, n: number) {
  await expect(remote.getByTestId("remote-progress")).toContainText(`Finish ${n} of 10`);
  const left = Number(await remote.getByRole("img", { name: /to finish/ }).innerText());
  return { left, route: suggestCheckout(left, 3, "double")! };
}

test("Checkout practice: the finish is the big number, a checkout ends the visit, and the result counts them", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Checkouts", ["Ann"], "61–100");
  // Finish 1: the suggested route, shown in the Checkout box, checks out.
  const firstFinish = await finishOn(remote, 1);
  const { left } = firstFinish;
  let { route } = firstFinish;
  expect(left).toBeGreaterThanOrEqual(61);
  expect(left).toBeLessThanOrEqual(100);
  await expect(tv.getByTestId("score-0")).toHaveText(String(left));
  await expect(tv.getByTestId("aim")).toHaveText(route.join(" "));
  await expect(remote.getByTestId("aim")).toHaveText(route.join(" "));
  for (const d of route) await tap(remote, d);
  await expect(remote.getByTestId("remote-hint")).toHaveText("Checked out. Darts out, then Next player");
  await expect(tv.getByTestId("score-0")).toHaveText("0");
  await expect(tv.getByText("Checked out · take the darts out")).toBeVisible();
  await expect(remote.getByTestId("remote-progress")).toContainText("1 checked out");
  await shot(tv, "checkout-tv");
  await next(remote);
  // Finish 2: three misses, no checkout.
  await expect(remote.getByTestId("remote-progress")).toContainText("Finish 2 of 10");
  for (let i = 0; i < 3; i++) await tap(remote, "MISS");
  await expect(remote.getByTestId("remote-hint")).toHaveText("Visit done. Darts out, then Next player");
  await next(remote);
  // Finishes 3 to 10: each taken out on its route.
  for (let f = 3; f <= 10; f++) {
    ({ route } = await finishOn(remote, f));
    for (const d of route) await tap(remote, d);
    if (f < 10) await next(remote);
  }
  await expect(remote.getByTestId("winner")).toHaveText("Ann checked out 9 of 10");
  await expect(tv.getByTestId("winner")).toHaveText("Ann checked out 9 of 10");
  await expect(tv.getByTestId("list-score-0")).toHaveText("9 of 10");
  await expect(tv.getByTestId(/^list-0-/)).toHaveCount(10);
  await expect(remote.getByTestId("list-text")).toHaveText(/^Made: .+ Missed: \d+\.$/);
  await expect(tv.getByText("A rematch deals 10 new finishes.")).toBeVisible();
  await remote.getByRole("button", { name: "Rematch" }).click();
  await expect(remote.getByTestId("remote-progress")).toContainText("Finish 1 of 10");
  await shot(tv, "checkout-tv-end");
  await close();
});

test("Checkout practice with two players: same finishes, and the rail counts the other's checkouts", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Checkouts", ["Ann", "Bob"]);
  const first = await finishOn(remote, 1);
  expect(first.left).toBeLessThanOrEqual(60);
  for (const d of first.route) await tap(remote, d);
  await next(remote);
  // Bob gets the same first finish; Ann's checkout shows in the rail.
  await expect(tv.getByTestId("current-player")).toHaveText("Bob");
  await expect(tv.getByTestId("score-1")).toHaveText(String(first.left));
  await expect(tv.getByTestId("score-0")).toHaveText("1");
  await expect(tv.getByRole("complementary", { name: "Other players" })).toContainText("of 1 so far");
  await shot(tv, "checkout-tv-two");
  await close();
});

test("Checkouts of all finishes with three turns: what is left stays for the next turn", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Checkouts", ["Ann"], "All", "Three");
  await expect(tv.getByTestId("game-label")).toHaveText("Checkouts · 2–170");
  await expect(remote.getByTestId("remote-progress")).toContainText("Finish 1 of 10 · turn 1 of 3 · 0 checked out");
  for (let i = 0; i < 3; i++) await tap(remote, "MISS");
  await next(remote);
  await expect(tv.getByText("Finish 1 of 10 · turn 2 of 3 · 0 checked out")).toBeVisible();
  await close();
});

test("121: one higher after a finish, and a correction of an earlier turn asks first", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "121", ["Ann"]);
  await expect(tv.getByTestId("score-0")).toHaveText("121");
  const route = suggestCheckout(121, 3, "double")!;
  for (const d of route) await tap(remote, d);
  await expect(tv.getByText("Made 121 · 122 next")).toBeVisible();
  await next(remote);
  await expect(tv.getByTestId("score-0")).toHaveText("122");
  await expect(tv.getByText("Finishing 122 · turn 1 of 3 · number 2 of 10 · highest 121")).toBeVisible();
  await shot(tv, "up-tv");
  await shot(remote, "up-remote");
  // It was no finish after all: the dart at 122 wasn't for 120 or 121.
  await tap(remote, "S20");
  await remote.getByRole("group", { name: "Last visit, Ann" }).getByRole("button").last().click();
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(remote.getByTestId("remote-hint")).toContainText("That changes the next number: 1 dart after it goes.");
  await remote.waitForTimeout(800);
  await remote.getByRole("button", { name: "Miss", exact: true }).click();
  await expect(tv.getByText(/Finishing 121 · turn 2 of 3 · number 1 of 10/)).toBeVisible();
  await close();
});

test("Weakest doubles: the double is the big number with why it is this one, and the end lists them", async ({
  browser,
}) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Weakest doubles", ["Ann", "Bob"]);
  await expect(tv.getByTestId("why")).toHaveText("At random, until Knurl knows your doubles better");
  await expect(tv.getByTestId("score-0")).toHaveText(/^(D\d+|Bull)$/);
  await shot(tv, "doubles-tv");
  await shot(remote, "doubles-remote");
  const first = (await tv.getByTestId("score-0").innerText()).replace("Bull", "DB");
  for (let visit = 0; visit < 20; visit++) {
    await expect(remote.getByTestId("remote-progress")).toContainText(`${Math.floor(visit / 2) + 1} of 10`);
    for (let i = 0; i < 3; i++) await tap(remote, visit === 0 && i === 0 ? first : "MISS");
    if (visit < 19) await next(remote);
  }
  await expect(tv.getByTestId("winner")).toHaveText("Weakest doubles 10 rounds done");
  await expect(tv.getByTestId("list-score-0")).toHaveText("1 of 30");
  await expect(tv.locator(".is-winner")).toHaveCount(0);
  await expect(remote.getByTestId("list-text")).toHaveText("Ann 1 of 30 · Bob 0 of 30. The list is on the scoreboard.");
  expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await shot(tv, "doubles-tv-end");
  await close();
});

test("Halve it: the score is halved after the third dart without a hit, and not before", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Halve it", ["Ann"]);
  await expect(tv.getByTestId("score-0")).toHaveText("15");
  await expect(tv.getByTestId("score-box")).toHaveText("40");
  for (const d of ["MISS", "S20"]) await tap(remote, d);
  await expect(tv.getByTestId("why")).toHaveText("Nothing hit yet: 40 becomes 20");
  await expect(tv.getByTestId("score-box")).toHaveText("40");
  await tap(remote, "MISS");
  await expect(tv.getByText("Halved · take the darts out")).toBeVisible();
  await expect(remote.getByTestId("score-box")).toHaveText("20");
  await expect(remote.getByTestId("remote-hint")).toHaveText("Halved. Darts out, then Next player");
  await close();
});

test("Shanghai: one ends the game, and a correction takes it back to where it was", async ({ browser }) => {
  const { tv, remote, close } = await room(browser);
  await start(remote, "Shanghai", ["Ann", "Bob"]);
  for (const d of ["S1", "D1"]) await tap(remote, d);
  await expect(tv.getByTestId("why")).toHaveText("Shanghai: treble left");
  await tap(remote, "T1");
  await expect(tv.getByTestId("winner")).toHaveText("Ann wins with Shanghai in round 1");
  await expect(tv.getByTestId("list-0-0")).toContainText("Shanghai");
  // For a moment the darts do nothing: the result came where the board was.
  await remote.waitForTimeout(800);
  await remote.getByRole("group", { name: "Last visit" }).getByRole("button").last().click();
  await remote.getByRole("button", { name: "S1, single 1" }).click();
  await expect(tv.getByTestId("current-player")).toHaveText("Ann");
  await expect(tv.getByTestId("score-box")).toHaveText("4");
  // Next does nothing either, just after an answer.
  await remote.waitForTimeout(800);
  await next(remote);
  await expect(tv.getByTestId("current-player")).toHaveText("Bob");
  await close();
});

test("the list at the end has everybody on a small TV, also with six players", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  // One finish each: the rows are as high as with ten.
  await tv.evaluate(async (name) => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    const say = (m: object) => ws.send(JSON.stringify(m));
    say({ type: "hello", protocol: 4, room: name, role: "remote" });
    const players = ["Ann", "Bartholomeus", "Cas", "Maximiliaan van der Berg", "Dirk", "Eva"];
    const config = { kind: "practice", game: "checkouts", players, range: "high", turns: 1, rounds: 1, seed: 1 };
    say({ type: "game.start", config });
    for (let i = 0; i < players.length; i++) {
      for (let d = 0; d < 3; d++) say({ type: "throw", dart: { segment: "MISS" } });
      if (i < players.length - 1) say({ type: "takeout" });
    }
  }, code);
  await expect(tv.getByTestId("winner")).toContainText("tie on 0");
  await expect(tv.getByTestId(/^list-\d-0$/)).toHaveCount(6);
  await expect(tv.getByText(/^A rematch deals/)).toBeVisible();
  expect(await tv.locator(".tv-won").evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
  await ctx.close();
});

test("the screens after a leg and a match have everybody on a small TV", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const play = async (config: object, script: string) => {
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    const thrown = script.split(" ").map((s) => {
      if (s === "|") return { type: "takeout" };
      return { type: "throw", dart: { segment: s, ...segmentCenter(parseSegment(s)) } };
    });
    await tv.evaluate(
      async ([room, config, thrown]) => {
        const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
        await new Promise((r) => (ws.onopen = r));
        const hello = { type: "hello", protocol: 4, room, role: "remote" };
        for (const m of [hello, { type: "game.start", config }, ...thrown]) ws.send(JSON.stringify(m));
      },
      [code, config, thrown] as const,
    );
  };
  const fits = async (what: string) => {
    const over = await tv
      .locator(".tv-won")
      .evaluate((e) => Math.max(e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth));
    expect(over, what).toBeLessThanOrEqual(0);
  };
  const six = ["Ann", "Bartholomeus", "Cas", "Maximiliaan van der Berg", "Dirk", "Eva"];
  const long = ["Maximiliaan", "Bartholomea", "Wilhelmina", "Emmanuelle", "Christiaan", "Annemarijn"];
  const picture = tv.getByText("Where the darts landed");

  // Cricket has room for three beside the picture of the darts.
  await play({ kind: "cricket", players: six.slice(0, 3) }, "T20 T19 T18 | | | T17 T16 T15 | | | DB SB");
  await expect(tv.getByTestId("winner")).toBeVisible();
  await expect(picture).toBeVisible();
  await fits("Cricket, three");

  // X01 only for two. Ann wins both legs: in the second one she is up after the others.
  for (const n of [2, 3, 6]) {
    const players = six.slice(0, n);
    await play({ kind: "x01", players, startScore: 2, legs: 2 }, `D1 ${"| ".repeat(n)}D1`);
    await expect(tv.getByTestId("winner")).toContainText("wins, 2 legs to 0");
    await expect(picture).toHaveCount(n === 2 ? 1 : 0);
    await expect(tv.getByTestId(/^legs-/)).toHaveCount(n);
    await fits(`X01, ${n}`);
  }
  const name = tv.getByRole("cell", { name: six[3]! });
  expect(await name.evaluate((e) => e.scrollWidth - e.clientWidth), "the whole name").toBeLessThanOrEqual(0);

  // Between two legs, with as many circles as there can be.
  for (const n of [3, 6]) {
    const players = long.slice(0, n).map((first) => `${first} van den Berg`);
    await play({ kind: "x01", players, startScore: 2, legs: 11 }, "D1");
    await expect(tv.getByTestId("leg-winner")).toBeVisible();
    await expect(tv.getByTestId(/^standing-/)).toHaveCount(n);
    await fits(`between two legs, ${n}`);
  }
  await ctx.close();
});

test("the setup form with Practice fits a 320 px screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  // Each segment's options keep their labels apart: at least 56 px wide.
  const narrowest = () =>
    remote.evaluate(() =>
      Math.min(...[...document.querySelectorAll("[role=radio]")].map((r) => r.getBoundingClientRect().width)),
    );
  expect(await narrowest(), "Match").toBeGreaterThanOrEqual(56);
  await remote.getByRole("radio", { name: "Practice" }).click();
  for (const name of ["Around the clock", "Bob's 27", "121", "Weakest doubles", "Halve it", "Checkouts"]) {
    await remote.getByRole("radio", { name }).click();
    expect(await remote.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(320);
    expect(await narrowest(), name).toBeGreaterThanOrEqual(56);
  }
  // Each name on one line.
  const heights = await remote
    .getByRole("radiogroup", { name: "Game" })
    .getByRole("radio")
    .evaluateAll((all) => all.map((r) => r.getBoundingClientRect().height));
  expect(heights).toEqual(Array(8).fill(44));
  await expect(remote.getByRole("radio", { name: "Cricket" })).toHaveCount(0);
  await shot(remote, "practice-setup-320");
  await ctx.close();
});

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
] as const) {
  test(`Checkouts at ${width}×${height}: the TV bar keeps the caller on screen and has no round`, async ({
    browser,
  }) => {
    const tvCtx = await browser.newContext({ viewport: { width, height } });
    const tv = await tvCtx.newPage();
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const remote = await phoneCtx.newPage();
    await remote.goto(`/r/${code}/remote`);
    await expectOpen(remote);
    await start(remote, "Checkouts", ["Maximiliaan van der Berg"], "101–170");
    await expect(tv.getByTestId("game-label")).toHaveText("Checkouts · 101–170");
    await expect(tv.getByTestId("round")).toHaveCount(0);
    const caller = (await tv.getByRole("button", { name: /Caller/ }).boundingBox())!;
    expect(caller.x + caller.width).toBeLessThanOrEqual(width);
    expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    // The label stays on one line, cut short with an ellipsis if it must.
    const label = await tv.getByTestId("game-label").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        height: r.height,
        line: parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3,
      };
    });
    expect(label.height).toBeLessThan(label.line * 1.6);
    await shot(tv, `checkout-tv-bar-${width}`);
    await Promise.all([tvCtx.close(), phoneCtx.close()]);
  });
}
