/** The remotes of Ann and Bob in a match between two homes. SHOTS=<folder> */
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noProblems, SIZES } from "./camera-phone";
import { expectOpen, handled } from "./helpers";
import { ownServer } from "./training-server";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 7;
const URL = `http://127.0.0.1:${PORT}`;
let server: Awaited<ReturnType<typeof ownServer>>;
test.beforeAll(async () => {
  server = await ownServer(PORT, { TWO_HOMES: "on" });
});
test.afterAll(() => server.stop());

const post = async <T>(path: string, body: object = {}) => {
  const res = await fetch(`${URL}/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, `${path}: ${res.status}`).toBe(true);
  return (await res.json()) as T;
};

/** A remote at each board, with a game on. `legs`, `startScore`: of that game. */
async function match(
  browser: Browser,
  {
    startScore = 501,
    legs = 1,
    size = "390x844",
  }: { startScore?: number; legs?: number; size?: keyof typeof SIZES } = {},
) {
  const { code: home } = await post<{ code: string }>("rooms");
  const { room, key, link } = await post<{ room: string; key: string; link: string }>("matches", {
    home,
    name: "Ann's board",
  });
  const { key: bobsKey } = await post<{ key: string }>("matches/join", { room, link, name: "Bob's board" });
  const open = async (itsKey: string | null) => {
    const ctx = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 2, baseURL: URL });
    if (itsKey)
      await ctx.addInitScript(([name, k]) => localStorage.setItem(name, k), [`knurl.key.${room}`, itsKey] as const);
    const page = await ctx.newPage();
    await page.goto(`/r/${room}/remote`);
    await expectOpen(page);
    return page;
  };
  const [ann, bob] = [await open(key), await open(bobsKey)];
  await ann.evaluate(
    async ({ room, protocol, key, config }) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      Object.assign(window, { sockets: { other: ws } });
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "scoreboard", key }));
      ws.send(JSON.stringify({ type: "game.start", follows: null, config }));
    },
    {
      ...{ room, protocol: PROTOCOL_VERSION, key },
      config: { kind: "x01", players: ["Ann", "Bob"], startScore, legs, boards: [1, 2] },
    },
  );
  const of = (page: Page) => ({
    page,
    hint: page.getByTestId("remote-hint"),
    status: page.locator("#remote-status"),
    next: page.getByRole("button", { name: /^Next (player|leg)$/ }),
    miss: page.getByRole("button", { name: "Miss", exact: true }),
    undo: page.getByRole("button", { name: "Undo" }),
    name: page.getByTestId("remote-player"),
    types: async (...darts: string[]) => {
      const field = page.getByRole("textbox", { name: "Type a dart" });
      if (!(await field.isVisible())) await page.getByText("Type a dart", { exact: true }).click();
      for (const dart of darts) {
        await field.fill(dart);
        await field.press("Enter");
      }
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/remote-${name}-${size}.png` });
  };
  const done = async () => {
    for (const p of [ann, bob]) await p.context().close();
  };
  return { room, ann: of(ann), bob: of(bob), open, of, shot, done, sends: (m: object) => handled(ann, "other", m) };
}

test("a turn goes over by itself, and the remote of the home that isn't up can't enter anything", async ({
  browser,
}) => {
  const g = await match(browser, { size: "320x568" });
  await expect(g.ann.page.getByTestId("phone-bar")).toContainText("Ann's board");
  await expect(g.bob.hint).toHaveText("Ann is throwing at Ann's board.");
  for (const button of [g.bob.miss, g.bob.next, g.bob.undo]) await expect(button).toBeDisabled();
  // Brass is for where somebody throws now.
  const brass = await g.bob.next.evaluate(() => {
    const probe = Object.assign(document.createElement("i"), { style: "color: var(--k-brass)" });
    document.body.append(probe);
    return getComputedStyle(probe).color;
  });
  await expect(g.bob.next).not.toHaveCSS("background-color", brass);
  const slot = (page: Page) => page.getByRole("group", { name: "This visit" }).getByRole("button").first();
  await expect(slot(g.ann.page)).toHaveCSS("border-top-color", brass);
  await expect(slot(g.bob.page)).not.toHaveCSS("border-top-color", brass);
  await noProblems(g.bob.page, "Ann throws");
  await g.shot(g.bob.page, "waits");
  await g.ann.types("T20", "S5", "S1");
  await expect(g.ann.hint).toHaveText("Bob is up next.");
  await expect(g.ann.hint).toHaveText("Bob is throwing at Bob's board.", { timeout: 5000 });
  await expect(g.bob.name).toContainText("Bob");
  await expect(g.bob.miss).toBeEnabled();

  // Ann looks at her turn again. Then it doesn't go over by itself.
  await g.ann.undo.click();
  await expect(g.ann.status).toHaveText("Back to Ann's turn");
  await expect(g.ann.hint).toHaveText("Is this turn right? Then press Next player.", { timeout: 8000 });
  await expect(g.ann.miss).toBeDisabled();
  await g.shot(g.ann.page, "is-it-right");
  await g.ann.page.waitForTimeout(2500);
  await expect(g.ann.name).toContainText("Ann");
  await g.ann.next.click();
  await g.bob.types("S20");
  // Now Bob has a dart in the score.
  await expect(g.ann.undo).toBeDisabled();
  await g.done();
});

test("each home fixes only its own darts, also while the other one throws", async ({ browser }) => {
  const g = await match(browser);
  await g.ann.types("T20", "S5", "S1");
  await expect(g.bob.name).toContainText("Bob", { timeout: 5000 });
  await g.bob.types("S20");
  // What is in the slots is Bob's, and "Last visit" is hers.
  const slots = g.ann.page.getByRole("group", { name: "This visit" }).getByRole("button");
  await slots.first().click();
  await expect(g.ann.status).toHaveText("Only Bob's board can change this dart. Ask them to fix it.");
  const last = g.ann.page.locator(".last-visit");
  await expect(last).toContainText("Last visit · Ann");
  await last.getByRole("button").nth(1).click();
  await g.ann.page.locator(".fix-row").getByRole("button", { name: "Miss", exact: true }).click();
  await expect(g.ann.status).toContainText("Dart 2 is a miss now.");
  await expect(g.bob.page.locator(".last-visit")).toContainText("First visit");
  await g.shot(g.ann.page, "last-visit");
  await g.done();
});

test("the news of the other home waits for somebody who is fixing a dart", async ({ browser }) => {
  const g = await match(browser);
  await g.ann.types("T20", "S5", "S1");
  await expect(g.bob.miss).toBeEnabled({ timeout: 5000 });
  await g.bob.types("S20");
  const slot = g.bob.page.getByRole("group", { name: "This visit" }).getByRole("button").first();
  await slot.click();
  await expect(g.bob.hint).toContainText("What was dart 1?");
  await g.sends({ type: "correct", turn: 0, index: 1, dart: { segment: "S20" }, takesNone: true });
  await expect(g.bob.page.locator(".last-visit")).toContainText("First visit");
  await expect(g.bob.hint).toContainText("What was dart 1?");
  await slot.click();
  await expect(g.bob.status).toHaveText("Ann's dart 2 is S20 now. It was S5.");
  await g.done();
});

test("says when the other home is away, and that the match waits", async ({ browser }) => {
  const g = await match(browser);
  await g.ann.types("T20", "S5", "S1");
  await expect(g.ann.hint).toHaveText("Bob is throwing at Bob's board.", { timeout: 5000 });
  await g.bob.page.context().close();
  await expect(g.ann.hint).toHaveText("Bob's board is offline. The match waits, and no dart is lost.", {
    timeout: 10_000,
  });
  await expect(g.ann.hint).toHaveClass(/is-news/);
  await noProblems(g.ann.page, "Bob is offline");
  await g.shot(g.ann.page, "offline");
  // Leaving is the same as being offline, so somebody can end it.
  await g.ann.page.getByText("Game options").click();
  const asked = new Promise<string>((r) =>
    g.ann.page.once("dialog", (d) => {
      r(d.message());
      void d.accept();
    }),
  );
  await g.ann.page.getByRole("button", { name: "End game" }).click();
  expect(await asked).toBe("End this game without a winner? It also ends at Bob's board.");
  await expect(g.ann.page.getByRole("button", { name: "Start game" })).toBeVisible();
  await g.ann.page.context().close();
});

test("either home starts the next leg, and a remote without a board enters nothing", async ({ browser }) => {
  const g = await match(browser, { startScore: 101, legs: 2 });
  await g.ann.types("T20", "S1", "D20");
  await expect(g.bob.hint).toHaveText("Ann wins leg 1. Start the next leg when ready");
  await expect(g.bob.next).toBeEnabled();
  await g.bob.next.click();
  await expect(g.bob.name).toContainText("Bob");
  await expect(g.bob.miss).toBeEnabled();

  const nowhere = g.of(await g.open(null));
  await expect(nowhere.page.getByRole("heading", { name: "Which board are you at?" })).toBeVisible();
  await nowhere.page.getByRole("button", { name: "Only show the score" }).click();
  await expect(nowhere.hint).toHaveText("Choose your board first.");
  for (const button of [nowhere.miss, nowhere.next, nowhere.undo]) await expect(button).toBeDisabled();
  await noProblems(nowhere.page, "only shows the score");
  await g.shot(nowhere.page, "no-board");
  await nowhere.page.getByRole("button", { name: "Choose a board" }).click();
  await expect(nowhere.page.getByRole("heading", { name: "Which board are you at?" })).toBeVisible();
  await nowhere.page.context().close();
  await g.done();
});

test("a phone that the other home let in throws, and doesn't show what it can't do", async ({ browser }) => {
  const g = await match(browser, { size: "320x568" });
  // Ann can only let it in after 2 minutes. The server looks in its database at every message, so that is quicker.
  server.change("UPDATE match_keys SET guest = 'it', guest_role = 'remote' WHERE board = 2 AND room = ?", g.room);
  await g.bob.page.reload();
  await expectOpen(g.bob.page);
  await g.ann.types("T20", "S5", "S1");
  await expect(g.bob.miss).toBeEnabled({ timeout: 5000 });
  await g.bob.types("S20");
  await expect(g.ann.hint).toContainText("Bob is throwing");
  const only = g.bob.page.getByTestId("only-throws");
  const end = (page: Page) => page.getByRole("button", { name: "End game" });
  await g.bob.page.getByText("Game options").click();
  await expect(only).toContainText("This phone can only enter darts here. Ann's board let it in.");
  await expect(end(g.bob.page)).toHaveCount(0);
  await only.scrollIntoViewIfNeeded();
  await noProblems(g.bob.page, "let in");
  await g.shot(g.bob.page, "let-in");

  g.ann.page.once("dialog", (d) => void d.accept());
  await g.ann.page.getByText("Game options").click();
  await end(g.ann.page).click();
  await expect(only).toContainText("Ann's board sets up the next game.");
  await expect(g.bob.page.getByRole("button", { name: "Start game" })).toHaveCount(0);
  await noProblems(g.bob.page, "let in, between games");
  await g.shot(g.bob.page, "let-in-setup");

  // Somebody at that board says that it is theirs.
  server.change("UPDATE match_keys SET guest = NULL, guest_role = NULL WHERE room = ?", g.room);
  await g.bob.page.reload();
  await expect(g.bob.page.getByRole("button", { name: "Start game" })).toBeVisible();
  await expect(only).toHaveCount(0);
  await g.done();
});
