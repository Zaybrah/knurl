/** Two homes begin a match with a link, and go home again. SHOTS=<folder> */
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noProblems } from "./camera-phone";
import { ownServer } from "./training-server";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 5;
const URL = `http://127.0.0.1:${PORT}`;
let server: Awaited<ReturnType<typeof ownServer>>;
test.beforeAll(async () => {
  server = await ownServer(PORT, { TWO_HOMES: "on" });
});
test.afterAll(() => server.stop());

const PHONE = { width: 390, height: 844 };
const TV = { width: 1280, height: 720 };
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/start-${name}.png` });
};
/** Each device is a browser of its own. */
const device = async (browser: Browser, path: string, viewport = PHONE) => {
  const page = await (await browser.newContext({ viewport, baseURL: URL })).newPage();
  await page.goto(path);
  return page;
};
const newRoom = async () => {
  const res = await fetch(`${URL}/api/rooms`, { method: "POST" });
  return ((await res.json()) as { code: string }).code;
};
const roomOf = (page: Page) => /\/r\/([A-Z0-9]+)/.exec(page.url())![1]!;
const connected = (page: Page) => expect(page.getByTestId("connection")).toHaveAttribute("data-status", "open");

/** All of the lobby is on the screen, and its links are on one line each. */
const lobbyFits = async (tv: Page) => {
  // The one about two homes comes when the room has answered.
  await expect(tv.locator(".tv-lobby .link-more")).toHaveCount(2);
  for (const [width, height] of [
    [1920, 1080],
    [1024, 576],
    [1280, 720],
  ] as const) {
    await tv.setViewportSize({ width, height });
    const at = await tv.locator(".tv-lobby").evaluate((e) => ({
      over: [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth],
      lines: [...e.querySelectorAll(".link-more")].map((l) => {
        const text = document.createRange();
        text.selectNodeContents(l);
        return text.getClientRects().length;
      }),
    }));
    expect(at, `${width}`).toEqual({ over: [0, 0], lines: [1, 1] });
  }
};

/** Ann has a TV and a remote in her own room, and has made a link. */
async function begin(browser: Browser) {
  const home = await newRoom();
  const tv = await device(browser, `/r/${home}/scoreboard`, TV);
  await expect(tv.getByTestId("room-code")).toHaveText(home);
  await lobbyFits(tv);
  await shot(tv, "lobby");
  const ann = await device(browser, `/r/${home}/remote`);
  await connected(ann);
  await ann.getByRole("link", { name: "Play from two homes" }).click();
  await expect(ann.getByLabel("Name of your board")).toHaveValue("Our board");
  await ann.getByLabel("Name of your board").fill("Ann's board");
  await noProblems(ann, "begin");
  await shot(ann, "begin");
  await ann.getByRole("button", { name: "Make a link" }).click();
  const field = ann.getByLabel("Link for the other home");
  await expect(field).toHaveValue(/\/m\/[A-Z0-9]+#[\w-]{43}$/);
  const match = roomOf(ann);
  return { home, match, tv, ann, link: await field.inputValue() };
}
const close = (...pages: Page[]) => Promise.all(pages.map((p) => p.context().close()));

test("a home makes a link, its TV moves along, and the other home joins with it", async ({ browser }) => {
  const g = await begin(browser);
  await expect(g.tv.getByRole("status")).toHaveText("Going to the match room…");
  await shot(g.tv, "going");
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.match);
  await noProblems(g.ann, "the link");
  await shot(g.ann, "link");

  const bob = await device(browser, g.link);
  await expect(bob.getByRole("heading", { name: "Play with Ann's board" })).toBeVisible();
  await expect(bob.getByRole("button", { name: "Join" })).toBeDisabled();
  await noProblems(bob, "joining");
  await shot(bob, "join");
  await bob.getByLabel("Name of your board").fill("ann's board");
  await bob.getByRole("button", { name: "Join" }).click();
  await expect(bob.getByText("The other board has that name already.")).toBeVisible();
  await bob.getByLabel("Name of your board").fill("Bob's board");
  await bob.getByRole("button", { name: "Join" }).click();
  await expect(bob.getByText(`Match room ${g.match} · Bob's board`)).toBeVisible();
  await expect(bob.getByText("Another device at your home?")).toBeVisible();
  await noProblems(bob, "the roles");
  await shot(bob, "roles");
  // Nothing of the first home's own room.
  expect(await bob.content()).not.toContain(g.home);

  await expect(g.ann.getByText("Bob's board is in.")).toBeVisible({ timeout: 10_000 });
  await shot(g.ann, "in");
  // They can lose it, and it's their way to the games. Also after a reload.
  await g.ann.reload();
  await expect(g.ann.getByText("Did they lose the link? Send it again.")).toBeVisible();
  await expect(g.ann.getByRole("button", { name: "Copy link" })).toBeVisible();
  await noProblems(g.ann, "sending the link again");
  await shot(g.ann, "again");
  await bob.getByRole("link", { name: /^Remote/ }).click();
  await expect(bob.getByTestId("phone-bar")).toContainText("Bob's board");
  await close(g.tv, g.ann, bob);
});

test("the first home goes home and comes back, and stopping closes the room for both", async ({ browser }) => {
  const g = await begin(browser);
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.match);
  const bob = await device(browser, g.link);
  await bob.getByLabel("Name of your board").fill("Bob's board");
  await bob.getByRole("button", { name: "Join" }).click();
  await bob.getByRole("link", { name: /^Remote/ }).click();
  await connected(bob);
  await expect(g.ann.getByText("Bob's board is in.")).toBeVisible({ timeout: 10_000 });
  // Nobody has said yet at which board this one is.
  const other = await device(browser, `/r/${g.home}/remote`);
  await expect(other.getByRole("heading", { name: "Which board are you at?" })).toBeVisible({ timeout: 10_000 });

  await g.ann.getByRole("button", { name: "Play at home again" }).click();
  await expect(g.tv.getByRole("status")).toHaveText("Back to your own room…");
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.home);
  for (const page of [g.tv, g.ann]) await expect(page.getByText("You're back in your own room.")).toBeVisible();
  await lobbyFits(g.tv);
  await shot(g.tv, "back");
  await expect.poll(() => roomOf(other), { timeout: 10_000 }).toBe(g.home);
  await connected(other);
  await other.context().close();
  const again = g.tv.getByRole("button", { name: "Play with Bob's board" });
  await again.click();
  for (const page of [g.tv, g.ann]) await expect.poll(() => roomOf(page), { timeout: 10_000 }).toBe(g.match);

  await bob.getByRole("link", { name: "Play from two homes" }).click();
  await expect(bob.getByRole("button", { name: "Play at home again" })).toHaveCount(0);
  const asked = new Promise<string>((r) =>
    bob.once("dialog", (d) => {
      r(d.message());
      void d.accept();
    }),
  );
  await bob.getByRole("button", { name: "Stop playing from two homes" }).click();
  expect(await asked).toContain("To play again you need a new link.");
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.home, { timeout: 10_000 });
  await expect(g.tv.getByText("The match room is closed. You're back in your own room.")).toBeVisible();
  await expect(bob.getByRole("heading", { name: "The match room is closed." })).toBeVisible();
  await noProblems(bob, "over");
  await shot(bob, "over");
  await bob.getByRole("link", { name: "See the games" }).click();
  await expect(bob).toHaveURL(new RegExp(`/r/${g.match}/games`));
  // The link leads to the games from now on.
  await bob.goto(g.link);
  await expect(bob.getByRole("link", { name: "See the games" })).toBeVisible();
  await close(g.tv, g.ann, bob);
});

test("the page behind the link tries again when the server can't be reached", async ({ browser }) => {
  const g = await begin(browser);
  const context = await browser.newContext({ viewport: PHONE, baseURL: URL });
  await context.route("**/api/matches/look", (route) => route.abort());
  const bob = await context.newPage();
  await bob.goto(g.link);
  await expect(bob.getByText("This page also tries again by itself.")).toBeVisible();
  await noProblems(bob, "no server");
  await shot(bob, "no-server");
  await context.unroute("**/api/matches/look");
  await expect(bob.getByRole("heading", { name: "Play with Ann's board" })).toBeVisible({ timeout: 10_000 });
  await close(g.tv, g.ann, bob);
});

test("the link waits while the first home plays, and it hears when the other home is in", async ({ browser }) => {
  const g = await begin(browser);
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.match);
  // Before anybody has joined, the other home has no name.
  const entry = g.tv.getByRole("listitem").filter({ hasText: "The other home" });
  await expect(entry).toContainText("Hasn't joined yet");
  await shot(g.tv, "tv-nobody-yet");
  await g.ann.goto(`/r/${g.match}/remote`);
  await g.ann.getByRole("button", { name: "Start game" }).click();
  await expect(g.tv.getByTestId("current-player")).toBeVisible();
  // Longer than it takes to be offline.
  await g.tv.waitForTimeout(6000);
  await expect(g.tv.getByTestId("other-home")).toHaveCount(0);
  await expect(g.tv.locator(".tv-bar")).not.toContainText("offline");
  await shot(g.tv, "tv-game-nobody-yet");
  const asked = new Promise<string>((r) =>
    g.ann.once("dialog", (d) => {
      r(d.message());
      void d.accept();
    }),
  );
  await g.ann.getByText("Game options", { exact: true }).click();
  await g.ann.getByRole("button", { name: "End game" }).click();
  expect(await asked).toBe("End this game without a winner?");
  await g.ann.getByRole("link", { name: "Play from two homes" }).click();

  await g.ann.getByRole("button", { name: "Play at home again" }).click();
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.home);
  await lobbyFits(g.tv);

  await g.ann.getByRole("link", { name: "Your link for the other home" }).click();
  await expect(g.ann.getByText("Your link still waits for the other home.")).toBeVisible();
  await expect(g.ann.getByRole("button", { name: "Copy link" })).toBeVisible();
  await noProblems(g.ann, "the link waits");
  await shot(g.ann, "waits");
  // A new link leaves everybody where they are.
  await g.ann.getByRole("button", { name: "Make a new link" }).click();
  const link = () =>
    g.ann.evaluate((room) => localStorage.getItem(`knurl.link.${room}`), g.match).then((l) => `/m/${g.match}#${l}`);
  await expect.poll(link).not.toBe(new globalThis.URL(g.link).pathname + new globalThis.URL(g.link).hash);
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.home);
  await g.ann.getByRole("link", { name: "Back" }).click();
  await connected(g.ann);

  const bob = await device(browser, await link());
  await bob.getByLabel("Name of your board").fill("Bob's board");
  await bob.getByRole("button", { name: "Join" }).click();
  await bob.getByRole("link", { name: /^Remote/ }).click();
  await expect(bob.getByText("Ann's board isn't here now. They'll see in Knurl that you're in.")).toBeVisible();
  await noProblems(bob, "nobody here now");
  await shot(bob, "not-here");
  const isIn = "Bob's board is in and waits for you.";
  // The TV first says for 10 seconds that it's back in its own room.
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toBeVisible({ timeout: 15_000 });
  await lobbyFits(g.tv);
  await noProblems(g.ann, "the other home is in");
  await noProblems(g.tv, "the other home is in, on a TV");
  await shot(g.ann, "is-in");
  await shot(g.tv, "tv-is-in");

  // A short break of Bob's only device moves nothing, and after a longer one it goes.
  await bob.goto("about:blank");
  await g.ann.waitForTimeout(3000);
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toBeVisible();
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toHaveCount(0, { timeout: 10_000 });
  await bob.goto(`/r/${g.match}/remote`);
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toBeVisible();
  // A tap in the first moment was meant for something else. (Playwright's own click waits, and comes later.)
  await bob.goto("about:blank");
  await expect(g.ann.getByText(isIn)).toHaveCount(0, { timeout: 10_000 });
  await g.ann.evaluate(() => {
    new MutationObserver((_, o) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>(".with-button button")][0];
      if (!button) return;
      o.disconnect();
      requestAnimationFrame(() => button.click());
    }).observe(document.body, { childList: true, subtree: true });
  });
  await bob.goto(`/r/${g.match}/remote`);
  await expect(g.ann.getByText(isIn)).toBeVisible();
  await g.ann.waitForTimeout(1500);
  expect(roomOf(g.ann)).toBe(g.home);

  // Not during a game, and again with the result.
  await g.ann.getByRole("button", { name: "Start game" }).click();
  await expect(g.tv.getByTestId("current-player")).toBeVisible();
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toHaveCount(0);
  g.ann.on("dialog", (d) => void d.accept());
  await g.ann.getByText("Game options", { exact: true }).click();
  await g.ann.getByRole("button", { name: "End game" }).click();
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toBeVisible();
  await g.ann.evaluate(
    async ([room, protocol]) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      const joined = new Promise((r) => (ws.onmessage = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
      await joined;
      const config = { kind: "x01", players: ["Ann", "Cas"], startScore: 40 };
      ws.send(JSON.stringify({ type: "game.start", config }));
      ws.send(JSON.stringify({ type: "throw", dart: { segment: "D20" } }));
      await new Promise((r) => setTimeout(r, 300));
      ws.close();
    },
    [g.home, PROTOCOL_VERSION] as const,
  );
  await expect(g.ann.getByRole("button", { name: "Rematch" })).toBeVisible();
  for (const page of [g.tv, g.ann]) await expect(page.getByText(isIn)).toBeVisible();
  const buttons = ["Rematch", "New game on this screen", "Play with Bob's board"].map((name) =>
    g.tv.getByRole("button", { name }),
  );
  for (const [width, height] of [
    [1920, 1080],
    [1024, 576],
    [1280, 720],
  ] as const) {
    await g.tv.setViewportSize({ width, height });
    const at = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!));
    expect(new Set(at.map((b) => Math.round(b.y))).size, `${width}: in one row`).toBe(1);
    expect(at[2]!.x + at[2]!.width, `${width}: on the screen`).toBeLessThanOrEqual(width);
    expect(at[2]!.y + at[2]!.height, `${width}: on the screen`).toBeLessThanOrEqual(height);
  }
  await noProblems(g.tv, "the result, with the other home in");
  await shot(g.tv, "tv-is-in-result");
  await shot(g.ann, "is-in-result");

  // The button came back after that game, and does nothing in its first 0.7 seconds. This presses only once.
  await g.ann.waitForTimeout(800);
  await g.ann.getByRole("status").getByRole("button", { name: "Play with Bob's board" }).click();
  for (const page of [g.tv, g.ann]) await expect.poll(() => roomOf(page), { timeout: 10_000 }).toBe(g.match);
  await expect(bob.getByText("isn't here now")).toHaveCount(0);
  await close(g.tv, g.ann, bob);
});

test("a phone that came in with the QR code of the match hears where to go", async ({ browser }) => {
  const g = await begin(browser);
  await expect(g.tv.getByTestId("room-code")).toHaveText(g.match);
  // What the QR code on Ann's TV has.
  const key = await g.tv.evaluate((room) => localStorage.getItem(`knurl.key.${room}`), g.match);
  const phone = await device(browser, `/r/${g.match}#${key}`);
  await phone.getByRole("link", { name: /^Remote/ }).click();
  await connected(phone);
  const screen = await device(browser, `/r/${g.match}#${key}`, TV);
  await screen.getByRole("link", { name: /^Scoreboard/ }).click();
  await expect(screen.getByTestId("room-code")).toHaveText(g.match);
  await g.ann.getByRole("button", { name: "Play at home again" }).click();
  const behind = phone.getByText("Your other devices went back to your own room. Scan the QR code on your TV");
  await expect(behind).toBeVisible();
  await noProblems(phone, "stays behind");
  await shot(phone, "behind");
  const typeIt = screen.getByText("To go there too, type the code that's on them.");
  await expect(typeIt).toBeVisible();
  await lobbyFits(screen);
  for (const [width, height] of [
    [1920, 1080],
    [1024, 576],
    [1280, 720],
  ] as const) {
    await screen.setViewportSize({ width, height });
    const lines = await screen.locator(".tv-bar .k-banner > :not(.k-banner__dot)").evaluateAll((parts) =>
      parts.map((e) => {
        const text = document.createRange();
        text.selectNodeContents(e);
        return new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size;
      }),
    );
    expect(lines, `${width}: the message and the link`).toEqual([1, 1]);
  }
  await noProblems(screen, "a TV stays behind");
  await shot(screen, "tv-behind");
  await connected(g.ann);
  await g.ann.getByRole("link", { name: "Your link for the other home" }).click();
  await g.ann.getByRole("button", { name: "Go to the match room" }).click();
  await expect.poll(() => roomOf(g.ann), { timeout: 10_000 }).toBe(g.match);
  await expect(behind).toHaveCount(0);
  await expect(typeIt).toHaveCount(0);

  g.ann.on("dialog", (d) => void d.accept());
  await g.ann.getByRole("link", { name: "Play from two homes" }).click();
  await g.ann.getByRole("button", { name: "Stop playing from two homes" }).click();
  await expect(phone.getByText("This phone came in with the QR code of the match")).toBeVisible();
  await noProblems(phone, "closed, for a phone with the QR code");
  await shot(phone, "closed-scanned");
  await expect(screen.getByText("Type the code of your own room. It's on your other devices.")).toBeVisible();
  await shot(screen, "tv-closed-scanned");
  await phone.getByRole("button", { name: "Type a code" }).click();
  await expect(phone).toHaveURL(/\/join$/);
  await close(g.tv, g.ann, phone, screen);
});

test("inside another app the page asks to open the link in the browser", async ({ browser }) => {
  const g = await begin(browser);
  const context = await browser.newContext({
    viewport: PHONE,
    baseURL: URL,
    permissions: ["clipboard-read", "clipboard-write"],
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.25.1",
  });
  const bob = await context.newPage();
  await bob.goto(g.link);
  await expect(bob.getByText("This page is open inside another app, such as WhatsApp.")).toBeVisible();
  await noProblems(bob, "inside another app");
  await bob.setViewportSize({ width: 320, height: 568 });
  await bob.getByRole("button", { name: "Join" }).scrollIntoViewIfNeeded();
  await shot(bob, "in-app-320");
  await bob.getByRole("button", { name: "Copy link" }).click();
  await expect(bob.getByText("Link copied.")).toBeVisible();
  expect(await bob.evaluate(() => navigator.clipboard.readText())).toBe(g.link);
  await close(g.tv, g.ann, bob);
});

test("without matches between two homes there is no link, and a wrong one says so", async ({ browser }) => {
  const usual = await browser.newContext({ viewport: PHONE });
  const page = await usual.newPage();
  await page.goto("/");
  const code = await page.evaluate(async () => {
    const res = await fetch("/api/rooms", { method: "POST" });
    return ((await res.json()) as { code: string }).code;
  });
  await page.goto(`/r/${code}/remote`);
  await connected(page);
  await expect(page.getByRole("link", { name: "Past games in this room" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Play from two homes" })).toHaveCount(0);
  // Somebody can still have an address of it.
  for (const path of [`/r/${code}/two-homes/remote`, `/m/${code}#${"w".repeat(43)}`]) {
    await page.goto(path);
    await expect(page.getByText("This server doesn't have playing from two homes turned on.")).toBeVisible();
    await expect(page.getByRole("button")).toHaveCount(0);
    await noProblems(page, path);
  }
  await shot(page, "off");
  await page.getByRole("link", { name: "Go to Knurl" }).click();
  await expect(page).toHaveURL(/\/$/);
  await usual.close();

  const home = await newRoom();
  const wrong = await device(browser, `/m/${home}#${"w".repeat(43)}`);
  await expect(wrong.getByRole("heading", { name: "This link doesn't work any more" })).toBeVisible();
  await noProblems(wrong, "a wrong link");
  await wrong.context().close();
});
