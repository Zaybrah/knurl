/** A camera phone in a match between two homes, at Ann's board, while Bob throws at his own. SHOTS=<folder> */
import { PROTOCOL_VERSION } from "@knurl/protocol";
import type { Segment } from "@knurl/rules";
import { expect, test, type Browser } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { handled } from "./helpers";
import { ownServer } from "./training-server";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 2;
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

/** The match of Ann and Bob. The phone is at her board, or at none. Two remotes do what people press. */
async function match(
  browser: Browser,
  { chose, size, hasKey = true }: { chose: string; size: "390x844" | "320x568"; hasKey?: boolean },
) {
  const { code: home } = await post<{ code: string }>("rooms");
  const { room, key, link } = await post<{ room: string; key: string; link: string }>("matches", {
    home,
    name: "Ann's board",
  });
  const { key: bobsKey } = await post<{ key: string }>("matches/join", { room, link, name: "Bob's board" });
  const p = await phone(browser, {
    ...{ chose, dart: false, viewport: SIZES[size] },
    at: { url: URL, room, key: hasKey ? key : null },
  });
  await p.tv.evaluate(
    async ({ room, protocol, keys }) => {
      const sockets: Record<string, WebSocket> = {};
      Object.assign(window, { sockets });
      for (const [name, key] of Object.entries(keys)) {
        const ws = (sockets[name] = new WebSocket(`${location.origin.replace("http", "ws")}/ws`));
        await new Promise((r) => (ws.onopen = r));
        ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote", key }));
      }
    },
    { room, protocol: PROTOCOL_VERSION, keys: { ann: key, bob: bobsKey } },
  );
  const as = (who: "ann" | "bob") => ({
    says: (m: object) => handled(p.tv, who, m),
    throws: async (...darts: Segment[]) => {
      for (const segment of darts) await handled(p.tv, who, { type: "throw", dart: { segment } });
    },
    next: () => handled(p.tv, who, { type: "takeout" }),
  });
  const [ann, bob] = [as("ann"), as("bob")];
  await ann.says({
    type: "game.start",
    follows: null,
    config: { kind: "x01", players: ["Ann", "Bob"], startScore: 501, boards: [1, 2] },
  });
  const shot = async (name: string) => {
    if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/homes-${name}-${size}.png` });
  };
  return { ...p, ann, bob, shot };
}

test("while the other home throws the phone waits, and its board and buttons are off", async ({ browser }) => {
  const p = await match(browser, { chose: "manual", size: "320x568" });
  const says = p.camera.locator("#camera-says");
  const line = p.camera.locator(".does-it-count");
  const miss = p.camera.getByRole("button", { name: "Miss", exact: true });
  const out = p.camera.getByRole("button", { name: "Darts out" });
  await expect(p.bar).toContainText("Ann's board");
  await expect(says).toHaveText("Ann to throw");
  for (let i = 0; i < 3; i++) await miss.click();
  // By itself, after 2 seconds.
  await expect(says).toHaveText("Wait to throw", { timeout: 5000 });
  await expect(line).toHaveText("Darts here don't count now.");
  for (const button of [miss, out]) await expect(button).toBeDisabled();
  await p.bob.throws("T20");
  // His darts aren't in this board.
  await expect(p.camera.locator(".camera-slots")).not.toContainText("T20");
  await noProblems(p.camera, "the other home is up");
  await p.shot("tapping");
  await p.bob.next();
  await expect(says).toHaveText("Ann to throw");
  await expect(miss).toBeEnabled();
  await p.ctx.close();
});

test("a phone that isn't at a board counts nothing", async ({ browser }) => {
  const p = await match(browser, { chose: "manual", size: "320x568", hasKey: false });
  await expect(p.bar).toContainText("Room");
  await expect(p.camera.locator("#camera-says")).toHaveText("Not counting yet");
  await expect(p.camera.locator(".does-it-count")).toHaveText("Choose your board first.");
  await expect(p.camera.getByRole("button", { name: "Miss", exact: true })).toBeDisabled();
  await p.shot("no-board");
  await p.ctx.close();
});

test("the camera counts Ann's darts, waits while Bob throws, and goes on with one that came too early", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await match(browser, { chose: "model", size: "390x844" });
  const score = p.tv.getByTestId("score-0");
  // It starts during the game, and sees an empty board.
  await expect(p.status).toHaveText("Counting darts", { timeout: 40_000 });
  await putDart(p.camera, true);
  await expect(score).toHaveText("451", { timeout: 15_000 });
  await p.ann.throws("S1", "S1");
  await expect(p.status).toHaveText("Take the darts out");
  // The turn goes over by itself, and her dart is still in the board.
  await expect(p.camera.getByTestId("camera-player")).toContainText("Bob", { timeout: 5000 });
  await expect(p.status).toHaveText("Take the darts out");
  await p.shot("darts-left");
  await putDart(p.camera, false);
  await expect(p.status).toHaveText("Wait to throw", { timeout: 15_000 });
  await expect(p.line).toHaveText("Darts here don't count now.");
  await expect(p.camera.locator(".camera-picture")).toHaveClass(/is-neutral/);
  await noProblems(p.camera, "waits");
  await p.shot("waits");

  // Bob looks at his full turn again after it was over. Then it waits for his Next, and so does a dart at Ann's board.
  const player = p.camera.getByTestId("camera-player");
  await p.bob.throws("S5", "S5", "S5");
  await expect(player).toContainText("Ann", { timeout: 5000 });
  await p.bob.says({ type: "undo" });
  await expect(player).toContainText("Bob");
  // In the first 3 seconds after a dart came out, one in the same place is still that dart.
  await p.camera.waitForTimeout(3000);
  await putDart(p.camera, true);
  await expect(p.line).toHaveText("Your dart counts when you're up.", { timeout: 15_000 });
  await expect(p.status).toHaveText("Wait to throw");
  await expect(score).toHaveText("449");
  await noProblems(p.camera, "a dart waits");
  await p.shot("held");
  await p.bob.next();
  await expect(score).toHaveText("399");
  await expect(p.status).toHaveText("Counting darts");
  await p.shot("counts-again");
  // Its own takeout ends that turn.
  await putDart(p.camera, false);
  await expect(player).toContainText("Bob", { timeout: 20_000 });
  await p.ctx.close();
});

/** An outside camera at Ann's board sees four darts. The third was never one. */
async function falseThird(p: Awaited<ReturnType<typeof match>>, afterThree = async () => {}) {
  await p.tv.evaluate(
    async ({ room, protocol, key }) => {
      const page = window as unknown as { sockets: Record<string, WebSocket> };
      const ws = (page.sockets["camera"] = new WebSocket(`${location.origin.replace("http", "ws")}/ws`));
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "camera", key }));
    },
    { room: p.code, protocol: PROTOCOL_VERSION, key: p.key! },
  );
  const sees = (dart: number, segment: Segment, x: number, y: number) =>
    handled(p.tv, "camera", {
      ...{ type: "throw", source: "m", dart: { segment, x, y } },
      view: { id: "m", visit: 1, dart },
    });
  await handled(p.tv, "camera", { type: "camera.status", status: "watching", view: "m" });
  await sees(1, "T20", 0, -103);
  await sees(2, "S6", 120, 0);
  await sees(3, "S11", -120, 0);
  await expect(p.camera.getByTestId("connection")).toHaveAttribute("data-status", "open");
  await afterThree();
  await expect(p.tv.getByTestId("score-0")).toHaveText("424");
  await sees(4, "S3", 0, 60);
}

test("a false third dart is asked about at once, with the last visit to fix it in", async ({ browser }) => {
  const p = await match(browser, { chose: "manual", size: "390x844" });
  const says = p.camera.locator("#camera-says");
  // The turn went over, and that camera still sees her darts.
  await falseThird(p, () => expect(says).toHaveText("Take the darts out", { timeout: 5000 }));
  await expect(says).toHaveText("Check the darts first");
  await expect(p.camera.locator(".does-it-count")).toHaveText("Ann's darts. Wrong one? Tap it.");
  const slots = p.camera.locator(".camera-slots");
  await expect(slots).toContainText("T20");
  await expect(p.camera.getByRole("button", { name: "Miss", exact: true })).toBeDisabled();
  await noProblems(p.camera, "check the darts");
  await p.shot("fourth");
  await slots.getByRole("button").nth(2).click();
  await expect(says).toHaveText("Fix dart 3");
  await expect(p.camera.locator(".does-it-count")).toHaveText("Press what it was, or tap the board.");
  await p.shot("fourth-fixing");
  await p.camera.getByRole("button", { name: /^No dart/ }).click();
  // Bob hasn't thrown, so her turn comes back.
  await expect(says).toHaveText("Ann to throw");
  await p.ctx.close();
});

test("the camera page shows whose darts those are, and asks for the missing one once Bob has thrown", async ({
  browser,
}) => {
  const p = await match(browser, { chose: "model", size: "320x568" });
  await expect(p.status).toHaveText("Counting darts", { timeout: 40_000 });
  // Somebody stands in front of this camera, so only the other one counts them.
  await p.see(false);
  await p.camera.waitForTimeout(1500);
  await falseThird(p);
  await p.see(true);
  const player = p.camera.getByTestId("camera-player");
  await expect(p.status).toHaveText("Check the darts first", { timeout: 10_000 });
  await expect(p.line).toHaveText("Wrong one? Tap it.");
  await expect(player).toHaveText("Ann");
  await expect(p.camera.locator(".camera-side")).toContainText("424");
  await noProblems(p.camera, "a false third dart");
  await p.shot("fourth-camera");
  const slot = p.camera.locator(".camera-slots").getByRole("button").nth(2);
  await slot.click();
  await expect(p.camera.getByRole("button", { name: /^No dart/ })).toBeVisible();
  await expect(p.line).toHaveText("Press what it was, or tap the board.");
  await p.bob.throws("S1");
  await expect(p.line).toHaveText("Press the score of the missing dart.");
  await expect(p.camera.getByRole("button", { name: /^No dart/ })).toHaveCount(0);
  await p.shot("fourth-missing");
  // Without a connection nothing can be fixed, and the board looks like that.
  const board = p.camera.locator(".remote-board");
  await expect(board).toHaveAttribute("aria-disabled", "false");
  await p.camera.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(board).toHaveAttribute("aria-disabled", "true");
  await expect(board).toHaveAttribute("aria-disabled", "false", { timeout: 10_000 });
  await p.camera.locator(".fix-row").getByRole("button").first().click();
  await expect(p.tv.getByTestId("score-0")).toHaveText("432");
  // Back to who is up.
  await expect(player).toContainText("Bob");
  await p.ctx.close();
});
