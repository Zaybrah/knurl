/** The camera phone counted darts without a connection, and the game went on without them. SHOTS=<folder> */
import { expect, test } from "@playwright/test";
import { noProblems, phone, remoteOf, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";
import { expectOpen } from "./helpers";

const players = ["Ann", "Bob"];
const x01 = { kind: "x01", players, startScore: 501 };

test("a camera phone says which darts were refused after it had no connection, and not in a new game", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  // This one keeps its connection.
  const elsewhere = await browser.newContext();
  const tv = await elsewhere.newPage();
  await tv.goto(`/r/${p.code}/scoreboard`);
  await expectOpen(tv);
  const g = await remoteOf({ tv, code: p.code });
  await g.say({ type: "game.start", config: x01 });
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.camera.waitForTimeout(1500);
  const name = await p.nameAt();
  /** A dart lands and comes out while the phone has no connection. */
  const throwsAlone = async () => {
    await p.ctx.setOffline(true);
    await expect(p.bar).toContainText("Offline");
    await putDart(p.camera, true);
    await expect(p.camera.locator(".camera-slots")).toContainText("DB", { timeout: 10_000 });
    await putDart(p.camera, false);
    await expect(p.camera.getByTestId("camera-player")).toHaveText(/^Bob/, { timeout: 10_000 });
  };
  await throwsAlone();
  await g.say({ type: "takeout" });
  await p.ctx.setOffline(false);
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

  // With a new game nobody has to repair the last one.
  await g.say({ type: "game.start", config: x01 });
  await p.camera.waitForTimeout(6000);
  await throwsAlone();
  await g.say({ type: "game.start", config: x01 });
  await p.ctx.setOffline(false);
  await expect(p.bar).not.toContainText("Offline", { timeout: 15_000 });
  for (let i = 0; i < 6; i++) {
    await p.camera.waitForTimeout(500);
    await expect(p.status).not.toHaveText("Not added");
  }
  await elsewhere.close();
  await p.ctx.close();
});
