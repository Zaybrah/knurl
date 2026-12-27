/** The camera phone counted darts without a connection, and the game went on without them. SHOTS=<folder> */
import { expect, test, type Browser } from "@playwright/test";
import { noProblems, phone, remoteOf, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen } from "./helpers";

const players = ["Ann", "Bob"];
const x01 = { kind: "x01", players, startScore: 501 };

/** A game that goes on elsewhere while this camera phone has no connection. */
async function alone(browser: Browser, viewport: { width: number; height: number }) {
  const p = await phone(browser, { chose: "model", dart: false, viewport });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  // This one keeps its connection.
  const elsewhere = await browser.newContext();
  const remote = await elsewhere.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await expectOpen(remote);
  const g = await remoteOf({ tv: remote, code: p.code });
  await g.say({ type: "game.start", config: x01 });
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(1500);
  /** A dart lands and comes out while the phone has no connection. */
  const throwsAlone = async () => {
    await p.ctx.setOffline(true);
    await expect(p.bar).toContainText("Offline");
    await putDart(p.camera, true);
    await expect(p.camera.locator(".camera-slots")).toContainText("DB", { timeout: 10_000 });
    await putDart(p.camera, false);
    await expect(p.camera.getByTestId("camera-player")).toHaveText(/^Bob/, { timeout: 10_000 });
  };
  const online = async () => {
    await p.ctx.setOffline(false);
    await expect(p.bar).not.toContainText("Offline", { timeout: 15_000 });
  };
  const saysNothing = async () => {
    for (let i = 0; i < 6; i++) {
      await p.camera.waitForTimeout(500);
      await expect(p.status).toHaveText("Counting darts");
    }
  };
  const done = async () => {
    await elsewhere.close();
    await p.ctx.close();
  };
  return { p, g, throwsAlone, online, saysNothing, done };
}

test("a camera phone says which darts were refused after it had no connection", async ({ browser }) => {
  test.setTimeout(150_000);
  const { p, g, throwsAlone, online, done } = await alone(browser, SIZES["320x568"]);
  const name = await p.nameAt();
  await throwsAlone();
  await g.say({ type: "takeout" });
  await online();
  await expect(p.status).toHaveText("Not added", { timeout: 15_000 });
  const since = Date.now();
  await expect(p.line).toHaveText("DB. Check the score.");
  await expect(p.camera.locator(".camera-picture")).toHaveClass(/is-ok/);
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await noProblems(p.camera, "not added");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/not-added-320.png` });
  expect((await g.turns())[0]).toBe("MISS MISS MISS");
  // What goes first doesn't take its time away.
  await p.see(false);
  await expect(p.status).toHaveText("Board not in view", { timeout: 10_000 });
  await p.camera.waitForTimeout(3000);
  await p.see(true);
  await expect(p.status).toHaveText("Not added");
  await expect(p.status).toHaveText("Counting darts", { timeout: 25_000 });
  expect(Date.now() - since).toBeGreaterThan(22_000);
  await done();
});

test("it says nothing when people tapped that turn themselves, or in a new game", async ({ browser }) => {
  test.setTimeout(150_000);
  const { p, g, throwsAlone, online, saysNothing, done } = await alone(browser, SIZES["390x844"]);
  await throwsAlone();
  await g.throws("S1");
  await g.say({ type: "takeout" });
  await online();
  await saysNothing();

  await g.say({ type: "game.start", config: x01 });
  // A dart in the same place is only new when the old one has been gone for 5 seconds.
  await p.camera.waitForTimeout(6000);
  await throwsAlone();
  await g.say({ type: "game.start", config: x01 });
  await online();
  await saysNothing();
  await done();
});

test("with the phone on its side the darts stand below it, until somebody adds them", async ({ browser }) => {
  test.setTimeout(150_000);
  const { p, g, throwsAlone, online, done } = await alone(browser, { width: 568, height: 320 });
  await throwsAlone();
  await g.say({ type: "takeout" });
  await online();
  await expect(p.status).toHaveText("Not added", { timeout: 15_000 });
  await expect(p.line).toBeVisible();
  const name = await p.nameAt();
  await noProblems(p.camera, "not added, on its side");
  if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/not-added-568x320.png` });
  // The longest line there is, on a copy: React loses its place when its own text is changed.
  const longest = await p.camera.locator(".camera-side").evaluate((side) => {
    const copy = side.cloneNode(true) as HTMLElement;
    copy.querySelector("[data-testid=counting-line]")!.textContent = "Miss, Miss, Miss. Check the score.";
    side.replaceWith(copy);
    const line = copy.querySelector("[data-testid=counting-line]")!.getBoundingClientRect();
    const free = copy.querySelector(".camera-name")!.getBoundingClientRect().top - line.bottom;
    const below = copy.getBoundingClientRect().bottom;
    copy.replaceWith(side);
    return { lines: Math.round(line.height / 16), free, below: below - side.getBoundingClientRect().bottom };
  });
  expect(longest.lines).toBeLessThanOrEqual(2);
  expect(longest.free).toBeGreaterThanOrEqual(0);
  expect(longest.below).toBeLessThanOrEqual(0.5);
  await g.say({ type: "undo" });
  await g.throws("DB");
  await expect(p.status).toHaveText("Counting darts");
  await expect(p.line).toBeHidden();
  expect(await p.nameAt()).toBeCloseTo(name, 0);
  await done();
});
