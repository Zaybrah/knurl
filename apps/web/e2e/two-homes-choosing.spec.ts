/** Devices in the room of a match say at which board they are, and somebody there says yes or no. SHOTS=<folder> */
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noProblems } from "./camera-phone";
import { ownServer } from "./training-server";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 6;
const URL = `http://127.0.0.1:${PORT}`;
let server: Awaited<ReturnType<typeof ownServer>>;
test.beforeAll(async () => {
  server = await ownServer(PORT, { TWO_HOMES: "on" });
});
test.afterAll(() => server.stop());

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/choosing-${name}.png` });
};
const post = async <T>(path: string, body: object = {}) => {
  const res = await fetch(`${URL}/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, `${path}: ${res.status}`).toBe(true);
  return (await res.json()) as T;
};
const connected = (page: Page) => expect(page.getByTestId("connection")).toHaveAttribute("data-status", "open");

/** Ann's remote moves along, and Bob has a remote. Everybody else comes in with the code. */
async function match(browser: Browser) {
  const open = async (path: string, viewport = { width: 390, height: 844 }) => {
    const page = await (await browser.newContext({ viewport, baseURL: URL })).newPage();
    await page.goto(path);
    return page;
  };
  const { code: home } = await post<{ code: string }>("rooms");
  const ann = await open(`/r/${home}/remote`);
  await connected(ann);
  const { room, link } = await post<{ room: string; link: string }>("matches", { home, name: "Ann's board" });
  const { key } = await post<{ key: string }>("matches/join", { room, link, name: "Bob's board" });
  // As when somebody scans the code on the TV at Bob's.
  const bob = await open(`/r/${room}#${key}`);
  await expect(bob).toHaveURL(new RegExp(`/r/${room}$`));
  await bob.getByRole("link", { name: /^Remote/ }).click();
  await expect(bob.getByTestId("phone-bar")).toContainText("Bob's board");
  const close = (...more: Page[]) => Promise.all([ann, bob, ...more].map((p) => p.context().close()));
  return { room, key, ann, bob, open, close };
}
/** Somebody has read the question: before that no tap counts. */
const answer = async (page: Page, name: string) => {
  const button = page.locator(".board-question").getByRole("button", { name, exact: true });
  await expect(button).toBeVisible();
  await page.waitForTimeout(800);
  await button.click();
};
const row = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });

test("a remote that moved along says where it is, and sets up a game with a board for each player", async ({
  browser,
}) => {
  const g = await match(browser);
  await expect(g.ann.getByRole("heading", { name: "Which board are you at?" })).toBeVisible({ timeout: 10_000 });
  await expect(g.ann.locator(".board-row").first()).toContainText("Ann's board");
  await noProblems(g.ann, "the question");
  await shot(g.ann, "question");
  await row(g.ann, "Ann's board").click();
  await expect(g.ann.getByTestId("phone-bar")).toContainText("Ann's board");
  // It isn't asked again.
  await g.ann.reload();
  await expect(g.ann.getByTestId("phone-bar")).toContainText("Ann's board");

  await expect(g.ann.getByLabel("Board of Player 1")).toHaveValue("1");
  await expect(g.ann.getByLabel("Board of Player 2")).toHaveValue("2");
  await noProblems(g.ann, "the setup");
  await g.ann.getByLabel("Board of Player 2").scrollIntoViewIfNeeded();
  await shot(g.ann, "setup");
  const tv = await g.open(`/r/${g.room}#${g.key}`, { width: 1280, height: 720 });
  await tv.getByRole("link", { name: /^Scoreboard/ }).click();
  await tv.getByRole("button", { name: "or set one up here" }).click();
  // Bob sets it up, so he is the first one.
  await expect(tv.getByLabel("Board of Player 1")).toHaveValue("2");
  for (const [width, height] of [
    [1920, 1080],
    [1024, 576],
    [1280, 720],
  ] as const) {
    await tv.setViewportSize({ width, height });
    const at = await tv.locator(".players .player-row").evaluateAll((rows) =>
      rows.map((r) => {
        const [name, board, remove] = ["input", "select", "button"].map((s) =>
          r.querySelector(s)!.getBoundingClientRect(),
        );
        return (
          name!.right <= board!.left + 1 && board!.right <= remove!.left + 1 && Math.abs(name!.top - board!.top) < 30
        );
      }),
    );
    expect(at, `${width}`).toEqual([true, true]);
  }
  // Whoever sets it up, and in whatever order: the name of the board says whose it is.
  const setUp = async (page: Page, one: string, two: string) => {
    await page.getByLabel("Player 1 name").fill(one);
    await page.getByLabel("Player 2 name").fill(two);
  };
  const boards = async (page: Page, one: string, two: string, at: [string, string]) => {
    await expect(page.getByLabel(`Board of ${one}`)).toHaveValue(at[0]);
    await expect(page.getByLabel(`Board of ${two}`)).toHaveValue(at[1]);
  };
  await setUp(tv, "Ann", "Bob");
  await boards(tv, "Ann", "Bob", ["1", "2"]);
  await noProblems(tv, "the setup on a TV");
  await shot(tv, "tv-setup");
  await tv.context().close();

  // A board that somebody picked stays with that name, and goes along with the first name in an empty row.
  await g.ann.getByLabel("Board of Player 2").selectOption("1");
  await setUp(g.ann, "Eve", "Cas");
  await boards(g.ann, "Eve", "Cas", ["1", "1"]);
  await setUp(g.ann, "Eve", "Dan");
  await boards(g.ann, "Eve", "Dan", ["1", "2"]);
  await g.ann.getByRole("button", { name: "Start game" }).click();
  await expect(g.bob.getByTestId("remote-hint")).toHaveText("Eve is throwing at Ann's board.");
  await expect(g.ann.getByRole("button", { name: "Miss", exact: true })).toBeEnabled();

  // The next game: the names the other way round, and a practice game in between.
  g.ann.on("dialog", (d) => void d.accept());
  const end = async () => {
    await g.ann.getByText("Game options", { exact: true }).click();
    await g.ann.getByRole("button", { name: "End game" }).click();
    await expect(g.ann.getByLabel("Player 1 name")).toBeVisible();
  };
  await end();
  await setUp(g.ann, "Dan", "Eve");
  await boards(g.ann, "Dan", "Eve", ["2", "1"]);
  await g.ann.getByRole("radio", { name: "Practice" }).click();
  await g.ann.getByRole("button", { name: "Start game" }).click();
  await expect(g.bob.getByTestId("remote-hint")).toHaveText("Dan is throwing at Ann's board.");
  await end();
  await g.ann.getByRole("radio", { name: "Match" }).click();
  await setUp(g.ann, "Eve", "Dan");
  await boards(g.ann, "Eve", "Dan", ["1", "2"]);
  await g.close();
});

test("an address with a made-up code doesn't take a phone's place at its board", async ({ browser }) => {
  const g = await match(browser);
  await g.bob.goto(`/r/${g.room}#${"w".repeat(43)}`);
  await g.bob.getByRole("link", { name: /^Remote/ }).click();
  await connected(g.bob);
  await expect(g.bob.getByTestId("phone-bar")).toContainText("Bob's board");
  await expect(g.bob.getByRole("button", { name: "Start game" })).toBeVisible();
  expect(await g.bob.evaluate((room) => localStorage.getItem(`knurl.key.${room}`), g.room)).toBe(g.key);
  await g.close();
});

test("the setup only says after a while who can't enter scores or isn't connected", async ({ browser }) => {
  const g = await match(browser);
  const tv = await g.open(`/r/${g.room}#${g.key}`, { width: 1280, height: 720 });
  await tv.getByRole("link", { name: /^Scoreboard/ }).click();
  await expect(tv.getByRole("heading", { name: "Scan to join" })).toBeVisible();
  await row(g.ann, "Ann's board").click({ timeout: 10_000 });
  await g.ann.getByLabel("Board of Player 2").scrollIntoViewIfNeeded();
  const notes = g.ann.locator(".setup-note");
  /** Not in the first seconds, or a phone that drops out for a moment moves Start game. */
  const later = async (text: string, name: string) => {
    await g.ann.waitForTimeout(3000);
    await expect(notes).toHaveCount(0);
    await expect(notes).toHaveText([text], { timeout: 10_000 });
    await noProblems(g.ann, name);
    await g.ann.getByRole("button", { name: "Start game" }).scrollIntoViewIfNeeded();
    await shot(g.ann, name);
  };
  await g.bob.goto("about:blank");
  await later("Nobody can enter scores at Bob's board yet. They need a remote or a camera phone.", "setup-only-a-tv");
  await g.bob.goto(`/r/${g.room}/remote`);
  await expect(notes).toHaveCount(0);
  await tv.context().close();
  await g.bob.goto("about:blank");
  await later(
    "Bob's board isn't connected. To play without them, choose Play at home again first.",
    "setup-not-connected",
  );
  await expect(g.ann.getByRole("button", { name: "Start game" })).toBeEnabled();
  await g.close();
});

test("a phone with the code asks, and somebody at that board says no and yes", async ({ browser }) => {
  const g = await match(browser);
  const phone = await g.open(`/r/${g.room}/remote`);
  await row(phone, "Bob's board").click();
  await expect(phone.getByRole("heading", { name: "Waiting for Bob's board." })).toBeVisible();
  await noProblems(phone, "waiting");
  await shot(phone, "waiting");
  const question = g.bob.getByText("A phone wants to join Bob's board.");
  await expect(question).toBeVisible();
  await noProblems(g.bob, "somebody asks");
  await shot(g.bob, "asked");
  // A tap that was meant for what stood there before is no answer.
  await phone.getByRole("button", { name: "Choose again" }).click();
  await expect(question).toHaveCount(0);
  await g.bob.clock.install();
  await row(phone, "Bob's board").click();
  await expect(question).toBeVisible();
  const yes = g.bob.getByRole("button", { name: "Yes", exact: true });
  await yes.dblclick();
  // Well within the 0.7 seconds: a slow PC takes some time for these presses too. The exact time has a unit test.
  await g.bob.clock.runFor(400);
  await yes.click();
  await expect(question).toBeVisible();
  await expect(phone.getByRole("heading", { name: "Waiting for Bob's board." })).toBeVisible();
  await g.bob.clock.resume();
  await answer(g.bob, "No");
  await expect(phone.getByRole("heading", { name: "Bob's board said no." })).toBeVisible();
  await expect(phone.getByText("You can ask again in a minute.")).toBeVisible();
  await expect(phone.getByRole("button", { name: "Choose a board" })).toHaveCount(0);
  await expect(question).toHaveCount(0);
  await shot(phone, "no");

  // Another one there, while that one still has to wait.
  const tv = await g.open(`/r/${g.room}/scoreboard`, { width: 1280, height: 720 });
  await row(tv, "Bob's board").click();
  await expect(g.bob.getByText("A TV wants to join Bob's board.")).toBeVisible();
  await answer(g.bob, "Yes");
  await expect(tv.getByRole("heading", { name: "Scan to join" })).toBeVisible();
  // From now on that TV can say it too, in the place of its bar.
  const third = await g.open(`/r/${g.room}/remote`);
  await row(third, "Bob's board").click();
  await expect(tv.getByText("A phone wants to join Bob's board.")).toBeVisible();
  await noProblems(tv, "somebody asks");
  await shot(tv, "tv-asked");
  await answer(tv, "Yes");
  await expect(third.getByTestId("phone-bar")).toContainText("Bob's board");
  await third.context().close();
  await g.close(phone, tv);
});

test("a camera phone counts nothing until it has a board", async ({ browser }) => {
  const g = await match(browser);
  const camera = await g.open(`/r/${g.room}/camera`);
  await expect(camera.getByRole("heading", { name: "Which board are you at?" })).toBeVisible();
  await expect(camera.getByRole("button", { name: "Only show the score" })).toHaveCount(0);
  await g.close(camera);
});

test("both homes can take out what the first one let in, and the other one can keep it", async ({ browser }) => {
  const g = await match(browser);
  await row(g.ann, "Ann's board").click();
  const phone = await g.open(`/r/${g.room}/remote`);
  const letIn = async () => {
    await row(phone, "Bob's board").click();
    await answer(g.bob, "Yes");
    await expect(phone.getByTestId("phone-bar")).toContainText("Bob's board");
    // Ann can only do it when nobody is there for 2 minutes. The server looks in its database at every message.
    const last = "(SELECT max(rowid) FROM match_keys WHERE board = 2 AND room = ?)";
    server.change(`UPDATE match_keys SET guest = 'it', guest_role = 'remote' WHERE rowid = ${last}`, g.room);
    for (const page of [phone, g.bob, g.ann]) await page.reload();
  };
  await letIn();
  const question = g.bob.getByText("Ann's board let a phone in at your board while you were away.");
  await expect(question).toBeVisible();
  await expect(phone.getByText("Ann's board sets up the next game.")).toBeVisible();
  await noProblems(g.bob, "is it yours");
  await shot(g.bob, "is-it-yours");
  // The longest one on a TV, in the lobby and during a game: all of it is there, and so is what stands below it.
  const tv = await g.open(`/r/${g.room}#${g.key}`, { width: 1280, height: 720 });
  await tv.getByRole("link", { name: /^Scoreboard/ }).click();
  const onTv = async (name: string) => {
    for (const [width, height] of [
      [1920, 1080],
      [1024, 576],
      [1280, 720],
    ] as const) {
      await tv.setViewportSize({ width, height });
      const box = tv.locator(".board-question");
      await expect(box).toContainText("Is it yours?");
      const at = await box.evaluate((e) => {
        const here = e.getBoundingClientRect();
        const below = document.querySelector(".tv-lobby h1, .tv-name, .tv-title, .tv-label")!.getBoundingClientRect();
        return {
          cut: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1,
          room: here.top >= 0 && here.bottom <= below.top + 1,
          page: document.documentElement.scrollHeight <= innerHeight,
        };
      });
      expect(at, `${name} at ${width}`).toEqual({ cut: false, room: true, page: true });
    }
    await noProblems(tv, name);
    await shot(tv, `tv-${name}`);
  };
  await onTv("is-it-yours");
  await g.ann.evaluate(
    async ([room, protocol]) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      const key = localStorage.getItem(`knurl.key.${room}`);
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote", key }));
      const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, boards: [1, 2] };
      ws.send(JSON.stringify({ type: "game.start", follows: null, config }));
    },
    [g.room, PROTOCOL_VERSION] as const,
  );
  await expect(tv.getByTestId("score-0")).toHaveText("501");
  await onTv("is-it-yours-game");
  g.bob.once("dialog", (d) => void d.accept());
  await g.bob.getByText("Game options").click();
  await g.bob.getByRole("button", { name: "End game" }).click();
  await expect(tv.getByRole("heading", { name: "Scan to join" })).toBeVisible();
  await tv.context().close();
  await answer(g.bob, "It's ours");
  await expect(question).toHaveCount(0);
  await expect(phone.getByRole("button", { name: "Start game" })).toBeVisible();

  const last = "(SELECT max(rowid) FROM match_keys WHERE board = 2 AND room = ?)";
  server.change(`UPDATE match_keys SET guest = 'it', guest_role = 'remote' WHERE rowid = ${last}`, g.room);
  await g.ann.getByRole("link", { name: "Play from two homes" }).click();
  await expect(g.ann.getByText("You let a phone in at Bob's board.")).toBeVisible();
  await noProblems(g.ann, "take it out");
  await shot(g.ann, "take-out");
  // With a slow connection a second press isn't sent.
  await g.ann.route("**/api/matches/out", async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  g.ann.once("dialog", (d) => void d.accept());
  await g.ann.getByRole("button", { name: "Take it out" }).click();
  await expect(g.ann.getByRole("button", { name: "Take it out" })).toBeDisabled();
  await expect(g.ann.getByText("The phone is out at Bob's board.")).toBeVisible();
  // It can say again where it is. (The server knows no address of a device that only the database let in, so no "no".)
  await expect(phone.getByRole("heading", { name: "Which board are you at?" })).toBeVisible({ timeout: 15_000 });
  await expect(g.bob.getByText("Ann's board took out the phone that it let in at your board.")).toBeVisible();
  await g.close(phone);
});
