/** The second model that checks which number is the 20 (see extraCheck.ts), with stand-ins for both models. SHOTS=<folder> */
import { expect, test, type Browser, type Page, type Route } from "@playwright/test";
import { givesCheck, noProblems, phone, SIZES } from "./camera-phone";

const CHECKS = "Checking which number is the 20.";
const COULDNT = "The extra check of the 20 couldn't be loaded, so this phone asks you each time.";
const OFF =
  "The extra check of the 20 is off on this phone: the page closed by itself during it. So the phone asks you each time.";

async function start(browser: Browser, check: (route: Route) => Promise<void>, turned = 0) {
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"], check, turned });
  const at = (camera: Page) => ({
    status: camera.getByTestId("detector-status"),
    settings: camera.locator("[data-testid=camera-settings] > summary"),
    about: camera.getByTestId("extra-check"),
    again: camera.getByRole("button", { name: "Try it again" }),
    another: camera.getByRole("button", { name: "Another number" }),
    note: () => camera.evaluate(() => localStorage.getItem("knurl.check20")),
    shot: async (name: string) => {
      if (process.env.SHOTS) await camera.screenshot({ path: `${process.env.SHOTS}/check-${name}-320.png` });
    },
  });
  return { ...p, ...at(p.camera), at };
}
/** An answer that waits until the test lets it go. */
function held() {
  let go!: () => void;
  const there = new Promise<void>((resolve) => (go = resolve));
  return { go, check: (route: Route) => there.then(() => givesCheck(route)) };
}

test("counts when both models find the same 20, and the second one is gone after it", async ({ browser }) => {
  const p = await start(browser, givesCheck);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  expect(p.checkDownloads()).toBe(1);
  expect(await p.note()).toBeNull();
  await p.settings.click();
  await expect(p.about).toHaveCount(0);
  await p.ctx.close();
});

test("asks when the second model finds another 20, and goes on by itself when both agree", async ({ browser }) => {
  // The model that counts goes for the wires at the top, whatever number they have.
  const p = await start(browser, givesCheck, 36);
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  await p.settings.click();
  await expect(p.about).toHaveCount(0);
  await p.settings.click();
  await p.turns(0);
  // Not from under a finger.
  await p.camera.mouse.move(160, 60);
  await p.camera.mouse.down();
  await p.camera.waitForTimeout(8000);
  await expect(p.status).toHaveText("Check the 20");
  await p.camera.mouse.up();
  await expect(p.status).toHaveText("Board found", { timeout: 4000 });
  await p.ctx.close();
});

test("never overrules somebody who read another number, until the phone is moved", async ({ browser }) => {
  const p = await start(browser, givesCheck, 36);
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  await p.camera.waitForTimeout(800);
  await p.another.click();
  await p.turns(0);
  await p.camera.waitForTimeout(12_000);
  await expect(p.status).toHaveText("Check the 20");
  // Nothing looks any more, so it needn't be there.
  expect(await p.note()).toBeNull();
  await p.farther();
  await expect(p.status).toHaveText("Board found", { timeout: 15_000 });
  await p.ctx.close();
});

test("says that it checks, asks after 10 seconds, and takes the question away when the check comes after all", async ({
  browser,
}) => {
  const slow = held();
  const p = await start(browser, slow.check);
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  await expect(p.status).toHaveText("Starting");
  await noProblems(p.camera, "checking");
  await p.shot("checking");
  await expect(p.status).toHaveText("Check the 20", { timeout: 12_000 });
  // It is only slow, so there is nothing to say about it.
  await p.settings.click();
  await expect(p.about).toHaveCount(0);
  await p.settings.click();
  slow.go();
  await expect(p.status).toHaveText("Board found", { timeout: 15_000 });
  await p.ctx.close();
});

test("counts nothing during a check in a game, and says so after a second", async ({ browser }) => {
  let slow: ReturnType<typeof held> | null = null;
  const p = await start(browser, (route) => (slow ? slow.check(route) : givesCheck(route)));
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  // It comes from the browser's own copy next time, unless that is gone.
  await p.camera.route("**/models/knurl-check*", (route) => slow!.check(route));
  slow = held();
  await p.farther();
  await expect(p.status).toHaveText("Starting", { timeout: 10_000 });
  await expect(p.line).toHaveText("Darts don't count yet. Tap them below.");
  slow.go();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.ctx.close();
});

for (const [name, status, says] of [
  [
    "a server that doesn't have it",
    404,
    "This server doesn't have the extra check of the 20, so this phone asks you each time.",
  ],
  ["a server that fails", 500, `${COULDNT} It tries again by itself.`],
] as const)
  test(`asks at once and says why under Camera settings: ${name}`, async ({ browser }) => {
    const p = await start(browser, (route) => route.fulfill({ status, body: "No" }));
    await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
    // The question doesn't say it: people would press "20" without looking.
    await expect(p.camera.getByTestId("the-20-question")).toHaveText(
      "The camera isn't counting yet. Which number is between the blue lines?",
    );
    await p.settings.click();
    await expect(p.about).toHaveText(says);
    await expect(p.again).toHaveCount(0);
    await noProblems(p.camera, name);
    await p.about.scrollIntoViewIfNeeded();
    await p.shot(`couldnt-${status}`);
    // What a person says still counts.
    await p.camera.getByTestId("the-20-question").scrollIntoViewIfNeeded();
    await p.camera.waitForTimeout(800);
    await p.camera.getByRole("button", { name: "20", exact: true }).click();
    await expect(p.status).toHaveText("Board found");
    expect(await p.note()).toBeNull();
    await p.ctx.close();
  });

test("is off on a phone whose browser closed the page during it, until somebody tries it again", async ({
  browser,
}) => {
  let answer = held().check;
  const p = await start(browser, (route) => answer(route));
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  expect(await p.note()).toBe("busy");
  // As when there is no memory left: the page is gone, without a word to it.
  const url = p.camera.url();
  const gone = p.camera.waitForEvent("crash");
  void p.camera.goto("chrome://crash").catch(() => undefined);
  await gone;
  answer = givesCheck;
  const asked = p.checkDownloads();
  const camera = await p.ctx.newPage();
  await camera.goto(url);
  const q = p.at(camera);
  await expect(q.status).toHaveText("Check the 20", { timeout: 30_000 });
  await camera.waitForTimeout(3000);
  expect(p.checkDownloads()).toBe(asked);
  await q.settings.click();
  await expect(q.about).toHaveText(`${OFF}Try it againIf the page closes again, it goes off again.`);
  expect((await q.again.boundingBox())!.height).toBe(48);
  await noProblems(camera, "off");
  await q.about.scrollIntoViewIfNeeded();
  await q.shot("off");
  // Not during a game: that could cost people their turn.
  await p.tv.getByRole("button", { name: "or set one up here" }).click();
  await p.tv.getByRole("button", { name: "Start game" }).click();
  if ((await camera.locator("[data-testid=camera-settings]").getAttribute("open")) === null) await q.settings.click();
  await expect(q.again).toBeDisabled();
  await expect(q.about).toContainText("You can do this between games.");
  await p.ctx.close();
});

test("tries it again when somebody asks for that, and doesn't take a reload for a page that was closed", async ({
  browser,
}) => {
  let answer = held().check;
  const p = await start(browser, (route) => answer(route));
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  expect(await p.note()).toBe("busy");
  await p.camera.reload();
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  // Another page than this one left the note.
  await p.camera.goto("about:blank");
  answer = givesCheck;
  await p.ctx.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.left")) localStorage.setItem("knurl.check20", "busy");
    sessionStorage.setItem("e2e.left", "yes");
  });
  await p.camera.goto(`/r/${p.code}/camera`);
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  await p.settings.click();
  await p.again.click();
  await expect(p.status).toHaveText("Board found", { timeout: 15_000 });
  await expect(p.settings).toBeFocused();
  await p.settings.click();
  await expect(p.about).toHaveCount(0);
  expect(await p.note()).toBeNull();
  await p.ctx.close();
});
