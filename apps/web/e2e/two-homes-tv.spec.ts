/** The TVs of Ann and Bob in a match between two homes. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { handled } from "./helpers";
import { ownServer } from "./training-server";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 8;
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

/** A TV and a remote at each board. The remotes are sockets in the TV of their own home. */
async function match(browser: Browser, names = ["Ann's board", "Bob's board"]) {
  const { code: home } = await post<{ code: string }>("rooms");
  const made = await post<{ room: string; key: string; link: string }>("matches", { home, name: names[0] });
  const { room, link } = made;
  const { key: bobsKey } = await post<{ key: string }>("matches/join", { room, link, name: names[1] });
  const tv = async (key: string) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, baseURL: URL });
    await ctx.addInitScript(([name, k]) => localStorage.setItem(name, k), [`knurl.key.${room}`, key] as const);
    const page = await ctx.newPage();
    await page.goto(`/r/${room}/scoreboard`);
    await page.evaluate(
      async ({ room, protocol, key }) => {
        const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
        Object.assign(window, { sockets: { remote: ws } });
        await new Promise((r) => (ws.onopen = r));
        ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote", key }));
      },
      { room, protocol: PROTOCOL_VERSION, key },
    );
    return page;
  };
  const [ann, bob] = [await tv(made.key), await tv(bobsKey)];
  const says = (page: Page) => (m: object) => handled(page, "remote", m);
  const throws =
    (page: Page) =>
    async (...darts: string[]) => {
      for (const segment of darts) await says(page)({ type: "throw", dart: { segment } });
    };
  const start = (config: object = {}) =>
    says(ann)({
      ...{ type: "game.start", follows: null },
      config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501, boards: [1, 2], ...config },
    });
  const of = (page: Page) => ({
    ...{ page, says: says(page), throws: throws(page) },
    state: page.locator(".tv-state, .tv-cricket__side.is-now .tv-cricket__state"),
    bar: page.locator(".tv-bar"),
    other: page.getByTestId("other-home"),
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tv-homes-${name}.png` });
  };
  const noProblems = async (page: Page) => {
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  const done = () => Promise.all([ann, bob].map((p) => p.context().close()));
  return { room, ann: of(ann), bob: of(bob), start, shot, noProblems, done };
}

test("the lobby shows the devices of the own home, and one entry for the other", async ({ browser }) => {
  const g = await match(browser);
  const entry = g.ann.page.locator(".tv-device").filter({ hasText: "Bob's board" });
  await expect(entry).toContainText("TV and remote connected");
  await expect(g.ann.page.locator(".tv-device")).toHaveText([/This screen/, /Remote/, /Bob's board/]);
  await g.noProblems(g.ann.page);
  await g.shot(g.ann.page, "lobby");
  await g.done();
});

test("brass is only at the board that is up, and each TV says where", async ({ browser }) => {
  const g = await match(browser);
  await g.start();
  await expect(g.ann.state).toHaveText("You're up");
  await expect(g.bob.state).toHaveText("At Ann's board");
  await expect(g.bob.page.locator(".tv-thrower")).toHaveClass(/is-away/);
  await expect(g.ann.page.locator(".tv-thrower")).not.toHaveClass(/is-away/);
  await expect(g.ann.other).toHaveText("Bob's board");
  await g.shot(g.ann.page, "up");
  await g.shot(g.bob.page, "away");
  await g.noProblems(g.bob.page);
  await g.ann.throws("T20", "S5");
  await expect(g.ann.state).toHaveText("Dart 3 of 3");
  await expect(g.bob.page.getByTestId("score-0")).toHaveText("436");
  await g.ann.throws("S1");
  await expect(g.ann.state).toHaveText("Next: Bob");
  await expect(g.bob.state).toHaveText("You're up", { timeout: 5000 });

  // Ann takes it back, looks at it, and changes a dart after it is over.
  await g.ann.says({ type: "undo" });
  await expect(g.bob.bar).toContainText("Ann's turn goes on.");
  await expect(g.ann.state).toHaveText("Press Next when it's right");
  await g.ann.says({ type: "takeout" });
  await expect(g.bob.state).toHaveText("You're up");
  await g.ann.says({ type: "correct", turn: 0, index: 1, dart: { segment: "S20" }, takesNone: true });
  await expect(g.bob.bar).toContainText("Ann's dart 2 is S20 now. It was S5.");
  await g.noProblems(g.bob.page);
  await g.shot(g.bob.page, "news");
  await expect(g.ann.bar).not.toContainText("It was S5");
  await expect(g.bob.other).toBeVisible({ timeout: 12_000 });
  await g.done();
});

test("says when the other home is away", async ({ browser }) => {
  const g = await match(browser);
  await g.start();
  await g.ann.throws("T20", "S5", "S1");
  await expect(g.ann.state).toHaveText("At Bob's board", { timeout: 5000 });
  await g.bob.page.context().close();
  await expect(g.ann.state).toHaveText("The other board is offline", { timeout: 10_000 });
  await expect(g.ann.other).toHaveText("Bob's board: offline");
  await g.noProblems(g.ann.page);
  await g.shot(g.ann.page, "offline");
  await g.ann.page.context().close();
});

test("Cricket and long names fit, and a won leg says where the next one starts", async ({ browser }) => {
  const g = await match(browser, ["Bartholomeus's board", "Wilhelmina's board X"]);
  await g.start({ kind: "cricket", players: ["Bartholomeus Jan", "Wilhelmina Maria"], startScore: undefined });
  await expect(g.bob.state).toContainText("At Bartholomeus's board");
  await expect(g.ann.state).toContainText("You're up");
  for (const page of [g.ann.page, g.bob.page]) await g.noProblems(page);
  await g.shot(g.bob.page, "cricket");
  await g.done();

  const x = await match(browser);
  await x.start({ startScore: 101, legs: 2 });
  await x.ann.throws("T20", "S1", "D20");
  await expect(x.bob.page.getByText("Leg 2: Bob throws first, at Bob's board.")).toBeVisible();
  await x.bob.page.getByRole("button", { name: "Start next leg" }).click();
  await expect(x.bob.state).toHaveText("You're up");
  await x.done();
});

test("a TV that the other home let in only shows the score", async ({ browser }) => {
  const g = await match(browser);
  // Ann can only let it in after 2 minutes. The server looks in its database at every message, so that is quicker.
  server.change("UPDATE match_keys SET guest = 'it', guest_role = 'scoreboard' WHERE board = 2 AND room = ?", g.room);
  await g.bob.page.reload();
  const only = g.bob.page.getByRole("heading", { name: "This TV only shows the score here." });
  const setUp = g.bob.page.getByRole("button", { name: "or set one up here" });
  await expect(only).toBeVisible();
  await expect(g.bob.page.getByText("Ann's board let it in.")).toBeVisible();
  await expect(setUp).toHaveCount(0);
  await expect(g.bob.page.getByText("Scan the code")).toHaveCount(0);
  await expect(g.bob.page.getByRole("heading", { name: "Scan to join" })).toHaveCount(0);
  await g.noProblems(g.bob.page);
  await g.shot(g.bob.page, "let-in");

  await g.start({ startScore: 101, legs: 1 });
  await expect(g.bob.state).toHaveText("At Ann's board");
  await expect(only).toHaveCount(0);
  await g.ann.throws("T20", "S1", "D20");
  await expect(g.bob.page.getByText("Ann's board sets up the next game.")).toBeVisible();
  await expect(g.bob.page.getByRole("button", { name: "Rematch" })).toHaveCount(0);
  await expect(g.ann.page.getByRole("button", { name: "Rematch" })).toBeVisible();
  await g.noProblems(g.bob.page);
  await g.shot(g.bob.page, "let-in-result");
  await g.done();
});

test("says to press Next only when this home has a remote", async ({ browser }) => {
  const g = await match(browser);
  // Bob's remote makes way for a camera phone. Ann still has hers.
  await g.bob.page.evaluate(
    async ({ room, protocol }) => {
      const { sockets } = window as unknown as { sockets: Record<string, WebSocket> };
      sockets.remote!.close();
      const ws = (sockets.remote = new WebSocket(`${location.origin.replace("http", "ws")}/ws`));
      await new Promise((r) => (ws.onopen = r));
      const key = localStorage.getItem(`knurl.key.${room}`);
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "camera", key }));
    },
    { room: g.room, protocol: PROTOCOL_VERSION },
  );
  await g.start({ players: ["Bob", "Ann"], boards: [2, 1] });
  await g.bob.says({ type: "throw", dart: { segment: "T20" }, view: { id: "phone", visit: 0 } });
  await expect(g.bob.state).toHaveText("Dart 2 of 3");
  await g.bob.says({ type: "camera.status", status: "watching", view: "phone", asksDartsOut: true });
  await expect(g.bob.state).toHaveText("Darts out? Press it on the phone");
  // That is for the people there, also when nothing of that home is connected any more.
  await expect(g.ann.state).toHaveText("At Bob's board");
  await g.done();
});
