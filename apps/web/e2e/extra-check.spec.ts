/** The second model that checks which number is the 20 (see extraCheck.ts), with stand-ins for both models. SHOTS=<folder> */
import { expect, test, type Browser, type Page, type Route } from "@playwright/test";
import { givesCheck, givesUnsureCheck, noProblems, phone, SIZES } from "./camera-phone";

const CHECKS = "Checking which number is the 20.";
const COULDNT = "The extra check of the 20 couldn't be loaded, so this phone asks you each time.";
const OFF =
  "The extra check of the 20 is off on this phone: the page closed by itself during it. So the phone asks you each time.";

/** `left`: the note that a page before this one left. */
async function start(browser: Browser, check: (route: Route) => Promise<void>, turned = 0, left = "") {
  const p = await phone(browser, {
    ...{ chose: "model", dart: false, viewport: SIZES["320x568"], check, turned },
    before: async (ctx) => {
      if (left) await ctx.addInitScript((note) => localStorage.setItem("knurl.check20", note), left);
    },
  });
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

test("loads the second model only once the board is in view, and not right after the first one", async ({
  browser,
}) => {
  const p = await start(browser, givesCheck);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.camera.evaluate(() => caches.delete("knurl-models"));
  await p.ctx.addInitScript(() => void Object.assign(window, { away: true }));
  await p.camera.reload();
  await expect(p.status).toHaveText("Board not in view", { timeout: 30_000 });
  await p.camera.waitForTimeout(5000);
  expect([p.downloads(), p.checkDownloads()]).toEqual([2, 1]);
  await p.see(true);
  await expect(p.status).toHaveText("Board found", { timeout: 15_000 });
  expect(p.checkDownloads()).toBe(2);
  await p.ctx.close();
});

test("downloads both models once, also for later checks and after a reload", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser, givesCheck);
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  const downloads = () => [p.downloads(), p.checkDownloads()];
  expect(downloads()).toEqual([1, 1]);
  const checks = () => p.camera.evaluate(() => (window as unknown as { checks: number }).checks);
  await p.camera.evaluate(() => {
    const page = Object.assign(window as unknown as { checks: number; was: boolean }, { checks: 0, was: false });
    new MutationObserver(() => {
      const checks = document.querySelector("[data-testid=detector-status]")?.textContent === "Starting";
      if (checks && !page.was) page.checks++;
      page.was = checks;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  // The phone is moved a few times.
  for (const small of [true, false, true]) {
    await p.camera.evaluate((s) => void Object.assign(window, { small: s }), small);
    await p.camera.waitForTimeout(4000);
    await expect(p.status).toHaveText("Board found", { timeout: 20_000 });
  }
  expect(await checks()).toBe(3);
  await p.camera.reload();
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  expect(downloads()).toEqual([1, 1]);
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

test("remembers after a reload that somebody said 20, until somebody lets it ask again or the phone was turned", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await start(browser, givesUnsureCheck);
  const twenty = p.camera.getByRole("button", { name: "20", exact: true });
  const question = p.camera.getByTestId("the-20-question");
  const said = p.camera.getByTestId("said-twenty");
  const again = said.getByRole("button", { name: "Ask again" });
  const kept = () => p.camera.evaluate(() => localStorage.getItem("knurl.the20"));
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  await expect(said).toHaveCount(0);
  await p.camera.waitForTimeout(800);
  await twenty.click();
  await expect(p.status).toHaveText("Board found");
  expect(await kept()).not.toBeNull();
  await p.settings.click();
  await expect(said).toContainText(
    /^Somebody said at \d\d:\d\d which number is the 20\. Are all the scores wrong\? Then let the phone ask again\./,
  );
  expect((await again.boundingBox())!.height).toBe(48);
  await noProblems(p.camera, "somebody said it");
  await said.scrollIntoViewIfNeeded();
  await p.shot("said");

  // Nobody is asked again, also not for a moment.
  await p.ctx.addInitScript(() => {
    const page = Object.assign(window, { asked: false });
    new MutationObserver(() => {
      page.asked ||= document.querySelector("[data-testid=the-20-question]") !== null;
    }).observe(document, { childList: true, subtree: true });
  });
  await p.camera.reload();
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.camera.waitForTimeout(3000);
  expect(await p.camera.evaluate(() => (window as unknown as { asked: boolean }).asked)).toBe(false);

  // All scores are wrong, during a game.
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.settings.click();
  await again.click();
  await expect(question).toBeFocused();
  await expect(p.status).toHaveText("Check the 20");
  await expect(said).toHaveCount(0);
  expect(await kept()).toBeNull();
  await p.shot("asks-again");
  await p.camera.waitForTimeout(8000);
  await expect(p.status).toHaveText("Check the 20");
  await twenty.click();
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  expect(await kept()).not.toBeNull();

  // The phone was turned while the page was closed: the model that counts finds the same as before.
  await p.ctx.addInitScript(() => void Object.assign(window, { turned: 36 }));
  await p.camera.reload();
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  expect(await kept()).toBeNull();
  await p.ctx.close();
});

test("asks in every tab once somebody took the 20 back in one of them", async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await start(browser, givesUnsureCheck);
  await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  await p.camera.waitForTimeout(800);
  await p.camera.getByRole("button", { name: "20", exact: true }).click();
  await expect(p.status).toHaveText("Board found");
  const other = await p.ctx.newPage();
  await other.goto(p.camera.url());
  const second = p.at(other);
  await expect(second.status).toHaveText("Board found", { timeout: 30_000 });
  await second.settings.click();
  await other.getByRole("button", { name: "Ask again" }).click();
  await expect(second.status).toHaveText("Check the 20");
  await p.camera.bringToFront();
  await expect(p.status).toHaveText("Check the 20", { timeout: 15_000 });
  await expect(p.camera.getByTestId("the-20-question")).toBeVisible();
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
  // It only began to load it after a few seconds.
  await expect(p.status).toHaveText("Check the 20", { timeout: 17_000 });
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
  // The browser was short of space, so it has to be downloaded again.
  await p.camera.evaluate(() => caches.delete("knurl-models"));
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
  await expect.poll(p.note, { timeout: 10_000 }).toBe("jspi");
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

test("tries it once by itself when it went wrong in another build of ONNX Runtime", async ({ browser }) => {
  const p = await start(browser, givesCheck, 0, "busy");
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  expect(p.checkDownloads()).toBe(1);
  // The other build is still remembered, in case the phone gets that one again.
  expect(await p.note()).toBe("busy");
  await p.settings.click();
  await expect(p.about).toHaveCount(0);
  await p.ctx.close();
});

test("tries it again when somebody asks for that, and doesn't take a reload for a page that was closed", async ({
  browser,
}) => {
  let answer = held().check;
  const p = await start(browser, (route) => answer(route));
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  await expect.poll(p.note, { timeout: 10_000 }).toBe("jspi");
  await p.camera.reload();
  await expect(p.camera.getByText(CHECKS)).toBeVisible({ timeout: 30_000 });
  // Another page than this one left the note.
  await p.camera.goto("about:blank");
  answer = givesCheck;
  await p.ctx.addInitScript(() => {
    if (!sessionStorage.getItem("e2e.left")) localStorage.setItem("knurl.check20", "jspi");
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
