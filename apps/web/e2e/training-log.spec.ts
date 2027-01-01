/** A phone that sends its camera log by itself: what arrives, the question about it, and deleting it. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { trainingPhone } from "./training-phone";
import { asOwner, TRAINING_URL, trainingServer } from "./training-server";

const LOGS = "**/api/training/logs";
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/log-${name}.png` });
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

let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer();
});
test.afterEach(() => server.stop());

type Phone = Awaited<ReturnType<typeof trainingPhone>>;
const settings = (p: Phone) => p.camera.getByText("Camera settings", { exact: true }).click();
const panel = (p: Phone) => p.camera.getByTestId("training-panel");
const progress = (p: Phone) => p.camera.getByTestId("training-log");
const evenings = async () =>
  ((await (await asOwner("GET")).json()) as { evenings: { id: string; logs: { bytes: number }[] }[] }).evenings;
const logBytes = async () => (await evenings()).flatMap((e) => e.logs).reduce((sum, l) => sum + l.bytes, 0);
/** The lines of all logs in the download. Nothing in that file is compressed. */
async function lines() {
  const [evening] = await evenings();
  const file = Buffer.from(await (await asOwner("GET", `/evenings/${evening!.id}/file`)).arrayBuffer()).toString(
    "utf8",
  );
  return [...file.matchAll(/\{"t":\d+,"type":"[^\n]*\}\n/g)].map(([l]) => JSON.parse(l) as { type: string });
}

test("a game's log arrives by itself, without a sign, and says nothing about who played", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await trainingPhone(browser, { logs: true });
  await p.go();
  await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
  // Only the pictures have a sign.
  await expect(p.camera.getByTestId("saving-pictures")).toHaveText("Saving pictures");
  await expect(p.camera.getByTestId("log-recording")).toHaveCount(0);
  await settings(p);
  await expect(panel(p).getByRole("switch", { name: "Save pictures and camera log" })).toBeChecked();
  await expect(panel(p).getByText("New: send the camera log too.")).toHaveCount(0);
  await p.camera.getByText("Camera log", { exact: true }).click();
  const own = p.camera.getByTestId("camera-log");
  await expect(own).toContainText("This phone records its log by itself during games and sends it to this server");
  await expect(own.getByRole("button", { name: /recording/ })).toHaveCount(0);
  await expect(progress(p)).toHaveText(/^Log: sent up to \d\d:\d\d$/, { timeout: 45_000 });
  await expect(own.getByRole("button", { name: /^Save log as a file/ })).toBeVisible();
  await panel(p).scrollIntoViewIfNeeded();
  await noProblems(p.camera, "the log goes along");
  await shot(p.camera, "along-390");
  // The rest goes when the game is over, with the state that says so.
  const before = await logBytes();
  expect(before).toBeGreaterThan(0);
  await p.remote({ type: "game.abandon" });
  await expect.poll(async () => (await lines()).at(-1)?.type, { timeout: 15_000 }).toBe("stop");
  const types = (await lines()).map((l) => l.type);
  expect(types.slice(0, 5)).toEqual(["start", "twenty", "state", "camera", "board"]);
  // The check of the 20 was before the log began.
  const check = (await lines())[1] as { what?: string; counts?: boolean; ago?: number };
  expect(check).toMatchObject({ what: "check", counts: true });
  expect(check.ago).toBeGreaterThanOrEqual(0);
  // Also of the first dart, which it saw soon after the page was opened in the middle of a game.
  for (const type of ["frame", "saw", "sent", "light"]) expect(types).toContain(type);
  // Once what kind of device it is, without the name of its camera: here it has no camera on the back.
  const devices = (await lines()).filter((l) => l.type === "device");
  // The browser of these tests has a name of its own, so that isn't in it.
  expect(devices).toMatchObject([
    { system: expect.any(String) as unknown, inApp: false, camera: { gave: { width: 1920, height: 1080 } } },
  ]);
  expect(JSON.stringify(devices)).not.toMatch(/label|deviceId|Mozilla/);
  // The score that has it is the answer to what the phone sent.
  const log = (await lines()) as { type: string; op?: number; cause?: { op?: number } }[];
  const { op } = log.find((l) => l.type === "sent")!;
  expect(log.some((l) => l.type === "state" && l.cause?.op === op)).toBe(true);
  expect(JSON.stringify(await lines())).not.toMatch(new RegExp(`Annemarie|${p.room}|${p.game}`));
  // Between two games it records nothing.
  const after = await logBytes();
  await p.camera.waitForTimeout(3000);
  expect(await logBytes()).toBe(after);
  await p.ctx.close();
});

test("the log says that the browser closed the last page by itself, and not that somebody reloaded it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await trainingPhone(browser, { logs: true });
  await p.go();
  await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
  const count = async (type: string) =>
    (await evenings()).length && (await lines()).filter((l) => l.type === type).length;
  // In the first minutes a part goes every 5 seconds.
  await expect.poll(() => count("start"), { timeout: 10_000 }).toBe(1);
  await p.camera.reload();
  await expect.poll(() => count("start"), { timeout: 15_000 }).toBe(2);
  await p.camera.waitForTimeout(4000);
  expect(await count("lost")).toBe(0);

  const gone = new Promise((resolve) => p.camera.once("crash", resolve));
  const cdp = await p.ctx.newCDPSession(p.camera);
  void cdp.send("Page.crash" as "Page.close").catch(() => undefined);
  await gone;
  const next = await p.ctx.newPage();
  await next.goto(p.camera.url());
  await expect.poll(() => count("lost"), { timeout: 30_000 }).toBe(1);
  const lost = (await lines()).find((l) => l.type === "lost") as unknown as Record<string, number | string>;
  expect(lost).toMatchObject({ doing: "looking", soon: 1 });
  expect(lost["after"]).toBeGreaterThan(3000);
  expect(lost["after"]).toBeLessThan(60_000);
  expect(lost["looks"]).toBeGreaterThan(5);
  await p.ctx.close();
});

test("a phone that was on before is asked once, and sends no log until someone says yes", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await trainingPhone(browser, { viewport: { width: 320, height: 568 } });
  let asked = 0;
  p.camera.on("request", (r) => void (asked += r.url().endsWith("/api/training/logs") ? 1 : 0));
  await p.go();
  await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(2);
  await settings(p);
  await expect(panel(p).getByRole("switch", { name: "Save training pictures" })).toBeChecked();
  await expect(panel(p).getByText("New: send the camera log too.")).toBeVisible();
  await panel(p).getByRole("button", { name: "Send the log too" }).scrollIntoViewIfNeeded();
  await noProblems(p.camera, "the question");
  await shot(p.camera, "question-320");
  await panel(p).getByRole("button", { name: "Pictures only" }).click();
  await expect(panel(p).getByText("New: send the camera log too.")).toHaveCount(0);
  const also = panel(p).getByLabel("Also send the camera log");
  await expect(also).not.toBeChecked();
  await shot(p.camera, "pictures-only-320");
  // It isn't asked again.
  await p.remote({ type: "takeout" });
  await p.go(true);
  await settings(p);
  await expect(also).toBeVisible();
  await expect(panel(p).getByText("New: send the camera log too.")).toHaveCount(0);
  await p.remote({ type: "game.abandon" });
  await p.camera.waitForTimeout(3000);
  expect([asked, await logBytes()]).toEqual([0, 0]);
  // It goes, and the switch above it says so.
  await also.click();
  await expect(also).toHaveCount(0);
  await expect(panel(p).getByRole("switch", { name: "Save pictures and camera log" })).toBeChecked();
  await expect(progress(p)).toHaveText("Log: nothing sent yet");
  await p.remote({ type: "game.start", config: { kind: "x01", players: ["Annemarie"], startScore: 501 } });
  await p.camera.waitForTimeout(2000);
  await p.remote({ type: "game.abandon" });
  await expect.poll(logBytes, { timeout: 15_000 }).toBeGreaterThan(0);
  await noProblems(p.camera, "with the log");
  await shot(p.camera, "with-log-320");
  await p.camera.getByLabel("Scoring source").selectOption("manual");
  await expect(p.camera.getByText("While you score by tapping, this phone saves nothing new.")).toBeVisible();
  await p.ctx.close();
});

test("deletes the log that waits and the one on the server, and sends nothing from before that", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await trainingPhone(browser, { logs: true });
  await p.go();
  await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
  await settings(p);
  await expect(progress(p)).toHaveText(/^Log: sent up to/, { timeout: 45_000 });
  await p.camera.route(LOGS, (route) => route.abort());
  const question = new Promise<string>((resolve) =>
    p.camera.once("dialog", (d) => {
      resolve(d.message());
      void d.accept();
    }),
  );
  await p.camera.getByRole("button", { name: "Delete this phone's pictures and logs" }).click();
  expect(await question).toBe(
    "Delete all pictures and logs from this phone, also what was already sent? This can't be undone. Copies on the owner's computer aren't deleted at once. Copies that others have aren't deleted.",
  );
  await expect(p.camera.getByTestId("training-said")).toHaveText("Deleted. New ones will still be saved.");
  await expect(progress(p)).not.toHaveText(/sent up to/);
  const at = Date.now();
  expect(await logBytes()).toBe(0);
  await p.camera.waitForTimeout(1000);
  await p.remote({ type: "game.abandon" });
  await expect(progress(p)).toHaveText("Log: waiting to be sent");
  await p.camera.unroute(LOGS);
  await expect.poll(logBytes, { timeout: 30_000 }).toBeGreaterThan(0);
  const all = (await lines()) as { type: string; t: number }[];
  expect(all[0]!.type).toBe("start");
  // The two clocks are the same one here. The delete was done just before this.
  expect(Math.min(...all.map((l) => l.t))).toBeGreaterThan(at - 1500);
  // Off: what waits goes, and nothing more is sent.
  await panel(p).getByRole("switch", { name: "Save pictures and camera log" }).click();
  await expect(p.camera.getByText("Off. Nothing is saved.")).toBeVisible();
  await expect(p.camera.getByTestId("camera-log")).toContainText(
    'While "Save pictures and camera log" is off, the log stays on this phone',
  );
  await shot(p.camera, "off-390");
  await p.ctx.close();
});

test("the privacy page says what is in the log and where it goes", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await page.goto(`${TRAINING_URL}/privacy`);
  await expect(page.getByRole("heading", { name: "Training pictures and camera logs" })).toBeVisible();
  await expect(
    page.getByText("Copies that are fetched automatically follow the next time that happens.", { exact: false }),
  ).toBeVisible();
  await noProblems(page, "privacy");
  await ctx.close();
});
