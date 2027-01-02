/** /training, where the owner of a server turns on phones and looks after the pictures. SHOTS=<folder> saves screenshots. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  addPhone,
  addVisitor,
  asOwner,
  drawnPicture,
  playedRoom,
  sendLog,
  sendPicture,
  TRAINING_CODE,
  TRAINING_URL,
  trainingServer,
} from "./training-server";

const shotsDir = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/training-${name}.png`, fullPage: true });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
};

test("no other page loads anything of this one", async ({ page, request }) => {
  const scripts: string[] = [];
  page.on("response", (r) => {
    if (/\.(js|css)$/.test(new URL(r.url()).pathname)) scripts.push(r.url());
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create a room" })).toBeVisible();
  expect(scripts.length).toBeGreaterThan(0);
  for (const url of scripts) {
    expect(url).not.toMatch(/training/i);
    expect(await (await request.get(url)).text(), url).not.toMatch(
      /api\/training|Private code|training-grid|training-switch/,
    );
  }
  // The service worker would load it for everyone.
  expect(await (await request.get("/sw.js")).text()).not.toMatch(/assets\/training/i);
  await page.goto("/training");
  await expect.poll(() => scripts.some((url) => url.includes("Training-"))).toBe(true);
});

test("a server without a code has no such page", async ({ page }) => {
  const res = await page.goto("/training");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByLabel("Private code")).toHaveCount(0);
});

test.describe("on a server with a code", () => {
  let server: Awaited<ReturnType<typeof trainingServer>>;
  test.beforeEach(async () => {
    server = await trainingServer(10);
  });
  test.afterEach(() => server.stop());

  async function open(browser: Browser, viewport = { width: 390, height: 844 }) {
    // Narrow is a phone, with a finger; wide is a PC, with a mouse.
    const phone = viewport.width < 720;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
    const page = await ctx.newPage();
    const asked: string[] = [];
    page.on("request", (r) => asked.push(r.url()));
    await page.goto(`${TRAINING_URL}/training`);
    return { ctx, page, asked };
  }
  async function enter(page: Page, code = TRAINING_CODE) {
    await page.getByLabel("Private code").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
  }
  const evenings = (page: Page) => page.getByTestId("training-evening");
  const said = (page: Page) => page.getByTestId("training-said");
  /** Answers the next question, and returns what it was. */
  const answer = (page: Page, yes = true) =>
    new Promise<string>((resolve) =>
      page.once("dialog", (d) => {
        resolve(d.message());
        void (yes ? d.accept() : d.dismiss());
      }),
    );
  /** Three evenings: two phones now, one phone a day ago, and one almost two days ago. */
  async function filled(page: Page) {
    const at = await playedRoom(page);
    const [a, b] = [await addPhone(), await addPhone()];
    const jpeg = await drawnPicture(page, "test");
    for (const [key, hours, n] of [
      [a.key, 0, 3],
      [b.key, 0, 2],
      [a.key, 20, 4],
      [a.key, 40, 1],
    ] as const)
      for (let i = 0; i < n; i++) expect(await sendPicture(key, at, jpeg, { hours, turn: i })).toBe(201);
    return { a, b, at };
  }

  test("lets nobody in without the code, and never puts it in an address", async ({ browser }) => {
    const { ctx, page, asked } = await open(browser, { width: 320, height: 568 });
    await expect(page.getByRole("heading", { name: "Training pictures and logs" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn on for this phone" })).toHaveCount(0);
    const field = page.getByLabel("Private code");
    await expect(field).toHaveAttribute("type", "password");
    await page.getByLabel("Show code").check();
    await expect(field).toHaveAttribute("type", "text");
    await enter(page, "wrong code");
    await expect(page.getByRole("alert")).toHaveText("That code isn't right. Check it and try again.");
    await expect(field).toHaveValue("wrong code");
    await noProblems(page, "wrong code");
    await shot(page, "code-320x568");
    await ctx.setOffline(true);
    await enter(page);
    await expect(page.getByRole("alert")).toHaveText("No connection to the server. Try again.");
    await ctx.setOffline(false);
    for (let i = 0; i < 5; i++) {
      await enter(page, `wrong-${i}`);
      await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
    }
    await enter(page);
    await expect(page.getByRole("alert")).toHaveText(/^Too many wrong codes\. Try again in \d+ seconds?\.$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(asked.filter((url) => url.includes(TRAINING_CODE) || url.includes("wrong"))).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("wrong");
    await ctx.close();
  });

  test("turns a phone on and off, and off also without the code", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    await enter(page);
    await expect(page.getByText("No pictures yet.")).toBeVisible();
    await shot(page, "empty-390");
    await page.getByRole("button", { name: "Turn on for this phone" }).click();
    await expect(page.getByText("This phone is on. It saves pictures and its camera log during games.")).toBeVisible();
    await expect(page.getByTestId("training-phone").getByRole("heading")).toHaveText(/^Added .+ · this phone$/);
    const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("knurl.training") ?? "null") as unknown);
    expect(await kept()).toMatchObject({ saving: true });
    expect(JSON.stringify(await kept())).not.toContain(TRAINING_CODE);
    // Removed in the list: then it isn't on here either.
    let question = answer(page);
    await page.getByRole("button", { name: /^Remove phone/ }).click();
    expect(await question).toBe("Remove this phone? It stops saving.");
    await expect(page.getByRole("button", { name: "Turn on for this phone" })).toBeVisible();
    expect(await kept()).toBeNull();
    await page.getByRole("button", { name: "Turn on for this phone" }).click();
    await expect(page.getByText("This phone is on.")).toBeVisible();
    // After a reload the code is gone, and turning off works without it.
    await page.reload();
    await expect(page.getByLabel("Private code")).toBeVisible();
    await expect(page.getByText("This phone is on.")).toBeVisible();
    question = answer(page);
    await page.getByRole("button", { name: "Turn off for this phone" }).click();
    expect(await question).toBe(
      "Turn off for this phone? What hasn't been sent is deleted. What was already sent stays on the server.",
    );
    await expect(page.getByText("This phone is on.")).toHaveCount(0);
    expect(await kept()).toBeNull();
    const { phones } = (await (await asOwner("GET")).json()) as { phones: unknown[] };
    expect(phones).toEqual([]);
    await ctx.close();
  });

  test("on a PC it says to open the page on the phone, and keeps the delete buttons apart", async ({ browser }) => {
    const { ctx, page } = await open(browser, { width: 1280, height: 900 });
    await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(page.getByRole("heading", { name: "Turn on a phone" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn on for this phone" })).toHaveCount(0);
    await expect(page.getByText("People can get in a picture:")).toHaveCount(0);
    const box = async (name: string) => (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    const [download, remove] = [await box("Download everything"), await box("Delete everything")];
    expect(remove.y - (download.y + download.height)).toBeGreaterThan(24);
    // After a delete with the keyboard, the ring shows where the focus went.
    void answer(page);
    await evenings(page)
      .nth(1)
      .getByRole("button", { name: /^Delete/ })
      .focus();
    await page.keyboard.press("Enter");
    await expect(evenings(page).nth(1).getByRole("heading")).toBeFocused();
    await expect(evenings(page)).toHaveCount(2);
    const ring = await evenings(page)
      .nth(1)
      .getByRole("heading")
      .evaluate((h) => getComputedStyle(h).outlineStyle);
    expect(ring).not.toBe("none");
    await expect(said(page)).toHaveText("Deleted.");
    await expect(said(page)).toBeEmpty({ timeout: 8000 });
    await shot(page, "evenings-1280");
    await ctx.close();
  });

  test("a phone that was removed somewhere else is no longer on", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    const { id, key } = await addPhone();
    await page.evaluate((k) => localStorage.setItem("knurl.training", JSON.stringify(k)), { id, key, saving: false });
    await page.reload();
    await expect(page.getByText("This phone is set up, but saving is off under Camera settings.")).toBeVisible();
    await asOwner("DELETE", `/phones/${id}`);
    await page.reload();
    await expect(page.getByLabel("Private code")).toBeVisible();
    await expect(page.getByText("This phone is set up")).toHaveCount(0);
    await ctx.close();
  });

  test("the camera page has no switch any more for a phone that may no longer send", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    const { id, key } = await addPhone();
    await page.evaluate(
      (k) => {
        localStorage.setItem("knurl.training", JSON.stringify(k));
        localStorage.setItem("knurl.cameraSource", "manual");
      },
      { id, key, saving: true },
    );
    const { room } = await playedRoom(page);
    await asOwner("DELETE", `/phones/${id}`);
    await page.goto(`${TRAINING_URL}/r/${room}/camera`);
    const panel = page.getByTestId("training-panel");
    await expect(panel).toHaveText("This phone is off. It may no longer send pictures. Turn it on again at /training.");
    await expect(panel.getByRole("switch")).toHaveCount(0);
    await noProblems(page, "off on the camera page");
    await shot(page, "removed-camera-390");
    await ctx.close();
  });

  test("lists the evenings, and downloads one of them as a ZIP", async ({ browser }) => {
    const { ctx, page, asked } = await open(browser);
    const { b, at } = await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(evenings(page)).toHaveCount(3);
    await expect(evenings(page).nth(0)).toContainText("5 pictures · 1 MB · phones A and B · still going");
    await expect(evenings(page).nth(1)).toContainText("4 pictures · 1 MB · phone A");
    await expect(
      page.getByText(
        /^The pictures and logs use \d+ MB of the 10 MB allowed\. The server's disk has [\d,]+ GB free of [\d,]+ GB\.$/,
      ),
    ).toBeVisible();
    for (let i = 0; i < 3; i++) await expect(evenings(page).nth(i)).toContainText("Not downloaded yet");
    await expect(page.getByTestId("training-phone").nth(1)).toContainText(/Phone B on \w{3} \d+ \w+, from \d\d:\d\d/);
    // Two evenings can be on the same date, so the names have the time.
    await expect(
      evenings(page)
        .nth(0)
        .getByRole("button", { name: /^Delete .+, from \d\d:\d\d$/ }),
    ).toBeVisible();
    await noProblems(page, "evenings");
    await shot(page, "evenings-390");

    const downloading = page.waitForEvent("download");
    await evenings(page)
      .nth(1)
      .getByRole("button", { name: /^Download/ })
      .click();
    await expect(
      evenings(page)
        .nth(1)
        .getByRole("button", { name: /^Download/ }),
    ).toHaveText("Getting the file ready…");
    const file = await downloading;
    expect(file.suggestedFilename()).toMatch(/^knurl-training-\d{4}-\d\d-\d\d-[0-9a-f]{12}\.zip$/);
    const zip = await readFile(await file.path());
    expect(zip.toString("latin1", 0, 4)).toBe("PK\x03\x04");
    expect(zip.toString("latin1").match(/-A-dart\.jpg/g)).toHaveLength(4 * 2 + 4);
    await expect(evenings(page).nth(1)).not.toContainText("Not downloaded yet");
    await expect(evenings(page).nth(0)).toContainText("Not downloaded yet");
    // Still the same page, and the code in no address.
    await expect(page.getByRole("heading", { name: "Training pictures and logs" })).toBeVisible();
    expect(asked.filter((url) => url.includes(TRAINING_CODE))).toEqual([]);

    // The log of a game says on what kind of phone it was.
    const camera = { kind: "main", gave: { width: 1080, height: 1920 }, most: { width: 4032, height: 3024 } } as const;
    const kind = { browser: "Safari", browserVersion: "27.0", model: "iPhone", camera } as const;
    expect(await sendLog(b.key, at, kind)).toBe(201);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(
      evenings(page).nth(0).getByText("Phone B: iPhone · Safari 27.0 · main camera · 1080 x 1920", { exact: true }),
    ).toBeVisible();
    await expect(evenings(page).nth(1)).not.toContainText("iPhone");
    await noProblems(page, "the kind of phone");
    if (shotsDir)
      await evenings(page)
        .nth(0)
        .screenshot({ path: `${shotsDir}/kind-of-phone-320.png` });
    await ctx.close();
  });

  test("marks an evening as test only, and deletes one evening, one phone's pictures, or everything", async ({
    browser,
  }) => {
    const { ctx, page } = await open(browser);
    await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    const last = evenings(page).nth(2);
    await last.getByLabel("Test only: never train on these").check();
    await expect(said(page)).toHaveText("Saved.");
    await expect(last.getByLabel("Test only: never train on these")).toBeChecked();
    // Not saved, so it goes back.
    await ctx.setOffline(true);
    await last.getByLabel("Test only: never train on these").uncheck();
    await expect(page.getByRole("alert")).toContainText(
      "The server didn't answer. This may already be changed. Check before you try again.",
    );
    await expect(last.getByLabel("Test only: never train on these")).toBeChecked();
    await ctx.setOffline(false);

    let question = answer(page, false);
    await last.getByRole("button", { name: /^Delete/ }).click();
    expect(await question).toMatch(
      /^Delete 1 picture of .+, from \d\d:\d\d\? This can't be undone\. You haven't downloaded it yet\. This is a test evening\.$/,
    );
    await expect(evenings(page)).toHaveCount(3);

    question = answer(page);
    await evenings(page)
      .nth(1)
      .getByRole("button", { name: /^Delete/ })
      .click();
    expect(await question).toMatch(
      /^Delete all 4 pictures of .+, from \d\d:\d\d\? This can't be undone\. You haven't downloaded them yet\.$/,
    );
    await expect(evenings(page)).toHaveCount(2);
    await expect(said(page)).toHaveText("Deleted.");
    // The focus goes to the evening that took its place.
    await expect(evenings(page).nth(1).getByRole("heading")).toBeFocused();

    question = answer(page);
    await page
      .getByTestId("training-phone")
      .nth(1)
      .getByRole("button", { name: /^Delete its pictures/ })
      .click();
    expect(await question).toMatch(
      /^Delete all 2 pictures from the phone added \d+ \w+, \d\d:\d\d( \(phone B on \w{3} \d+ \w+\))?\? That's from every evening, also the test evenings\./,
    );
    await expect(evenings(page).nth(0)).toContainText("3 pictures");
    question = answer(page);
    await page
      .getByTestId("training-phone")
      .nth(1)
      .getByRole("button", { name: /^Remove phone/ })
      .click();
    // It has none left.
    expect(await question).toMatch(/\? It stops saving\.$/);
    await expect(page.getByTestId("training-phone")).toHaveCount(1);
    await expect(said(page)).toHaveText("Phone removed.");

    question = answer(page);
    await page.getByRole("button", { name: "Delete everything" }).click();
    expect(await question).toBe(
      "Delete all 4 pictures from every evening, also the test evenings? This can't be undone. Not everything has been downloaded.",
    );
    await expect(page.getByText("No pictures yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download everything" })).toHaveCount(0);
    await ctx.close();
  });

  test("shows visitors apart, and uses what they sent only after the owner has looked at it", async ({ browser }) => {
    await server.stop();
    server = await trainingServer(10, { TRAINING_ASK: "true" });
    const { ctx, page } = await open(browser, { width: 320, height: 568 });
    const at = await playedRoom(page);
    const jpeg = await drawnPicture(page, "test");
    const own = await addPhone();
    const visitor = await addVisitor(page, at.room);
    expect(await sendPicture(own.key, at, jpeg)).toBe(201);
    for (const hours of [0, 1, 1]) expect(await sendPicture(visitor, at, jpeg, { hours })).toBe(201);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    const part = (name: RegExp) => page.getByRole("radio", { name });
    await expect(part(/^Your phones$/)).toBeChecked();
    await expect(evenings(page)).toHaveCount(1);
    await expect(evenings(page)).toContainText("1 picture ·");
    await part(/^Visitors · 1$/).click();
    await expect(evenings(page)).toHaveCount(1);
    await expect(evenings(page)).toContainText("3 pictures ·");
    await expect(evenings(page).getByRole("heading")).toHaveText(/, \d\d:\d\d to \d\d:\d\d$/);
    await expect(evenings(page)).toContainText("Not looked at yet: not used");
    await expect(page.getByTestId("training-phone")).toContainText("Visitor since");
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await noProblems(page, "visitors");
    await shot(page, "visitors");

    await page.getByRole("button", { name: /^Look at pictures of/ }).click();
    const [notYet, training, testing] = [/^Not yet:/, /^For training\./, /^For testing\./].map((name) =>
      page.getByRole("radio", { name }),
    ) as [Locator, Locator, Locator];
    await expect(notYet).toBeChecked();
    await noProblems(page, "visitors-evening");
    await shot(page, "visitors-evening");
    // Not while only a part of the pictures is on the page.
    await page.getByLabel("Show", { exact: true }).selectOption({ label: "Phone A (3)" });
    await expect(training).toBeDisabled();
    await expect(testing).toBeDisabled();
    await expect(page.getByText('You can choose this when "All pictures" is chosen')).toHaveCount(2);
    await page.getByLabel("Show", { exact: true }).selectOption({ label: "All pictures (3)" });
    // One comes in that isn't on the page.
    expect(await sendPicture(visitor, at, jpeg)).toBe(201);
    await training.click();
    await expect(page.getByRole("alert")).toContainText("Something came in after you opened this evening");
    await expect(notYet).toBeChecked();
    await expect(page.locator(".training-thumb")).toHaveCount(4);
    await page.locator(".training-thumb").first().click();
    await expect(page.getByText(/ · visit 1 · \d\d:\d\d/)).toBeVisible();
    await expect(page.getByText("Score of the whole turn: no darts")).toBeVisible();
    // It would lie over that.
    await expect(page.getByRole("alert")).toHaveCount(0);
    await shot(page, "visitors-picture");
    await page.goBack();
    await training.click();
    await expect(training).toBeChecked();
    // For testing is for the whole phone, so it asks.
    let ask = answer(page, false);
    await testing.click();
    expect(await ask).toMatch(/^Use this for testing\? Then nothing from phone A goes into a training/);
    await expect(training).toBeChecked();
    ask = answer(page);
    await testing.click();
    await ask;
    await expect(testing).toBeChecked();
    await testing.scrollIntoViewIfNeeded();
    await shot(page, "visitors-testing");
    await page.getByRole("button", { name: "All evenings" }).click();
    // Back where the owner was, and nothing left to look at.
    await expect(part(/^Visitors$/)).toBeChecked();
    await expect(evenings(page)).toContainText("For testing: never in a training");
    await expect(page.getByTestId("training-phone")).toContainText(" · for testing");
    // It goes into the training after all, and somebody downloads it: then that can't be undone.
    await page.getByRole("button", { name: /^Look at pictures of/ }).click();
    ask = answer(page);
    await training.click();
    expect(await ask).toMatch(/^Use this for training\? Then phone A is no test any more/);
    await expect(training).toBeChecked();
    await page.getByRole("button", { name: "All evenings" }).click();
    const file = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Download \w+ \d+/ }).click();
    await (await file).path();
    await page.getByRole("button", { name: /^Look at pictures of/ }).click();
    await expect(testing).toBeDisabled();
    await expect(
      page.getByText(/^Phone A was downloaded for training on .+ It can't be a test any more\.$/),
    ).toBeVisible();
    await testing.scrollIntoViewIfNeeded();
    await shot(page, "visitors-trained");
    await page.getByRole("button", { name: "All evenings" }).click();

    const question = answer(page);
    await page.getByRole("button", { name: "Delete everything from visitors" }).click();
    expect(await question).toMatch(/^Delete all 4 pictures from visitors, from every evening/);
    await expect(page.getByText("No pictures from visitors now.")).toBeVisible();
    await part(/^Your phones$/).click();
    await expect(evenings(page)).toContainText("1 picture ·");
    await ctx.close();
  });

  test("asks about what is there now, not when the page was opened", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    const { a } = await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(evenings(page).nth(0)).toContainText("5 pictures");
    // Two more come in while the page is open.
    const helper = await ctx.newPage();
    const at = await playedRoom(helper);
    const jpeg = await drawnPicture(helper, "more");
    const { evenings: before } = (await (await asOwner("GET")).json()) as { evenings: { id: string }[] };
    for (const turn of [8, 9]) expect(await sendPicture(a.key, at, jpeg, { turn })).toBe(201);
    await helper.close();
    const { evenings: after } = (await (await asOwner("GET")).json()) as { evenings: { id: string }[] };
    // A room of its own, so another evening: everything together is what grew.
    expect(after.length).toBe(before.length + 1);
    let question = answer(page, false);
    await page.getByRole("button", { name: "Delete everything" }).click();
    expect(await question).toMatch(/^Delete all 12 pictures from every evening/);
    await expect(evenings(page)).toHaveCount(4);
    // Another device deletes one. Then nothing is asked, and nothing else is deleted.
    const second = evenings(page).nth(2);
    await expect(second).toContainText("4 pictures");
    await asOwner("DELETE", `/evenings/${after[2]!.id}`);
    page.once("dialog", () => expect("a question").toBe("none"));
    await second.getByRole("button", { name: /^Delete/ }).click();
    await expect(said(page)).toHaveText("That was already deleted.");
    await expect(evenings(page)).toHaveCount(3);
    page.removeAllListeners("dialog");
    // One phone's pictures too.
    question = answer(page, false);
    await page
      .getByTestId("training-phone")
      .first()
      .getByRole("button", { name: /^Delete its pictures/ })
      .click();
    expect(await question).toMatch(/^Delete all 6 pictures from /);
    await ctx.close();
  });

  test("says what happened when the delete worked but the list didn't, or when nobody answered", async ({
    browser,
  }) => {
    const { ctx, page } = await open(browser);
    await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(evenings(page)).toHaveCount(3);
    const list = (url: URL) => url.pathname === "/api/training";
    let deleted = false;
    page.on("request", (r) => (deleted ||= r.method() === "DELETE"));
    await page.route(list, (route) => (deleted ? route.abort() : route.continue()));
    void answer(page);
    const last = () =>
      evenings(page)
        .last()
        .getByRole("button", { name: /^Delete/ });
    await last().click();
    await expect(page.getByRole("alert")).toContainText("Deleted. But the list couldn't be refreshed.");
    await expect(evenings(page)).toHaveCount(3);
    await expect(last()).toBeEnabled();
    // The buttons get their colour back in a moment, and the one under the pointer has another one.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await noProblems(page, "not refreshed");
    await page.unroute(list);
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(evenings(page)).toHaveCount(2);
    await expect(page.getByRole("alert")).toHaveCount(0);

    // The server deletes it, and its answer gets lost.
    await page.route("**/api/training/evenings/*", async (route) => {
      await route.fetch();
      await route.abort();
    });
    void answer(page);
    await last().click();
    await expect(page.getByRole("alert")).toHaveText(
      "The server didn't answer. This may already be deleted. Check before you try again.",
    );
    await expect(evenings(page)).toHaveCount(1);
    // The server says no.
    await page.unroute("**/api/training/evenings/*");
    await page.route("**/api/training/evenings/*", (route) => route.fulfill({ status: 500, json: { error: "No" } }));
    void answer(page);
    await last().click();
    await expect(page.getByRole("alert")).toHaveText("That didn't work. Nothing was deleted. Try again.");
    await expect(evenings(page)).toHaveCount(1);
    await ctx.close();
  });

  test("forgets the code and the pictures when the page is left", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    await filled(page);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await evenings(page)
      .first()
      .getByRole("button", { name: /^Look at pictures/ })
      .click();
    await expect(page.locator(".training-thumb img")).toHaveCount(5);
    // What a browser that keeps the page in memory does: the same page is there when someone comes back.
    const leave = () =>
      page.evaluate(() => void dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await leave();
    await expect(page.getByLabel("Private code")).toHaveValue("");
    await expect(page.locator("img")).toHaveCount(0);
    // Also what was only typed.
    await page.getByLabel("Private code").fill("half a co");
    await leave();
    await expect(page.getByLabel("Private code")).toHaveValue("");
    await enter(page);
    await expect(page.locator(".training-thumb img")).toHaveCount(5);
    await page.goto(`${TRAINING_URL}/privacy`);
    await page.goBack();
    await expect(page.getByLabel("Private code")).toHaveValue("");
    await ctx.close();
  });

  /** One evening: 29 pictures of phone A, and three of phone B, of which two of the whole view. */
  async function lookAt(page: Page) {
    const at = await playedRoom(page);
    const [a, b] = [await addPhone(), await addPhone()];
    for (let i = 0; i < 29; i++)
      expect(await sendPicture(a.key, at, await drawnPicture(page, `A ${i + 1}`), { turn: i, hours: 1 - i / 60 })).toBe(
        201,
      );
    for (const [turn, why, whole] of [
      [28, "person", true],
      [29, "no-board", true],
      [30, "out", false],
    ] as const)
      expect(await sendPicture(b.key, at, await drawnPicture(page, `B ${why}`), { turn, why, whole, hours: 0.4 })).toBe(
        201,
      );
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await page.getByRole("button", { name: /^Look at pictures/ }).click();
  }
  const thumbs = (page: Page) => page.locator(".training-thumb img");
  const show = (page: Page) => page.getByLabel("Show", { exact: true });
  const ask = (page: Page) => page.getByRole("button", { name: "Delete this picture" });
  const yes = (page: Page) => page.getByRole("button", { name: "Delete", exact: true });

  test("shows an evening's pictures small and large, and goes back the way it came", async ({ browser }) => {
    const { ctx, page, asked } = await open(browser);
    await lookAt(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^\w{3} \d+ \w+, from \d\d:\d\d$/);
    await expect(thumbs(page)).toHaveCount(24);
    // Those of the whole view first, larger, and also when someone changed the score.
    const heads = page.getByRole("heading", { level: 2 });
    await expect(heads).toHaveText(["Whole view (2): check these for people", "Around the board (30)"]);
    await expect(thumbs(page).nth(0)).toHaveAttribute("alt", "Phone B, visit 29, score changed");
    await expect(thumbs(page).nth(1)).toHaveAttribute("alt", "Phone B, visit 30, board not found");
    await expect(thumbs(page).nth(2)).toHaveAttribute("alt", "Phone A, visit 1, after a dart");
    await expect(page.getByText("Not sure? Delete the picture.")).toBeVisible();
    const box = async (n: number) => (await page.locator(".training-thumb").nth(n).boundingBox())!;
    // One in a row, as wide as the page; then three in a row, with more room above them.
    expect((await box(0)).width).toBeCloseTo(390 - 2 * 16, 0);
    expect((await box(4)).y).toBe((await box(2)).y);
    const [whole, head] = [await box(1), (await heads.nth(1).boundingBox())!];
    expect(head.y - (whole.y + whole.height)).toBeCloseTo(32, 0);
    await expect(show(page).getByRole("option")).toHaveText([
      "All pictures (32)",
      "Whole view (2)",
      "Phone A (29)",
      "Phone B (3)",
    ]);
    await expect
      .poll(() =>
        thumbs(page).evaluateAll((all) => all.filter((i) => (i as HTMLImageElement).naturalWidth === 480).length),
      )
      .toBe(24);
    await noProblems(page, "grid");
    await shot(page, "pictures-390");
    await page.getByRole("button", { name: "Show 8 more" }).click();
    await expect(thumbs(page)).toHaveCount(32);
    await expect(page.getByRole("button", { name: /^Show \d+ more/ })).toHaveCount(0);

    await page.locator(".training-thumb").nth(30).click();
    const large = page.locator(".training-large img");
    await expect(large).toHaveAttribute("alt", "Phone A, visit 29, after a dart");
    await expect(page.getByText("Phone A · visit 29 · 28 minutes in")).toBeVisible();
    await expect(page.getByText("After a dart · 31 of 32")).toBeVisible();
    await noProblems(page, "large");
    await shot(page, "picture-390");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Darts coming out · 32 of 32")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("After a dart · 31 of 32")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".training-thumb").nth(30)).toBeFocused();
    await expect(thumbs(page)).toHaveCount(32);
    // The browser's Back: from the picture to the grid, and from the grid to the evenings.
    await page.locator(".training-thumb").nth(2).click();
    await page.goBack();
    await expect(page.locator(".training-thumb").nth(2)).toBeFocused();
    await page.locator(".training-thumb").nth(2).click();
    await page.getByRole("button", { name: "Back to pictures" }).click();
    await expect(page.locator(".training-thumb").nth(2)).toBeFocused();
    await page.goBack();
    await expect(evenings(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^Look at pictures/ })).toBeFocused();
    expect(asked.filter((url) => url.includes(TRAINING_CODE))).toEqual([]);
    // What was shown is let go.
    await page.getByRole("button", { name: /^Look at pictures/ }).click();
    await expect(thumbs(page)).toHaveCount(24);
    const src = await thumbs(page).first().getAttribute("src");
    expect(src).toMatch(/^blob:/);
    await page.getByRole("button", { name: "All evenings" }).click();
    await expect(evenings(page)).toHaveCount(1);
    expect(
      await page.evaluate(
        (url) =>
          fetch(url!).then(
            () => true,
            () => false,
          ),
        src,
      ),
    ).toBe(false);
    await ctx.close();
  });

  test("shows those of the whole view apart, and deletes one picture, or one phone's of this evening", async ({
    browser,
  }) => {
    const { ctx, page } = await open(browser, { width: 1280, height: 900 });
    await lookAt(page);
    await expect(thumbs(page)).toHaveCount(24);
    expect((await page.locator(".training-thumb").first().boundingBox())!.width).toBeGreaterThanOrEqual(400);
    await shot(page, "pictures-1280");
    await show(page).selectOption("Whole view (2)");
    await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Whole view (2): check these for people"]);
    await expect(thumbs(page)).toHaveCount(2);
    await page.locator(".training-thumb").first().click();
    await ask(page).click();
    await yes(page).click();
    // The next one takes its place, and its text gets the focus.
    await expect(page.getByText("Board not found · 1 of 1")).toBeVisible();
    await expect(page.locator(".training-large p").first()).toBeFocused();
    await expect(said(page)).toHaveText("Deleted.");
    await ask(page).click();
    await yes(page).click();
    await expect(page.getByText("No pictures here.")).toBeVisible();
    await expect(said(page)).toHaveText("Deleted.");

    // None of the whole view are left, so there are no headings.
    await show(page).selectOption("All pictures (30)");
    await expect(thumbs(page)).toHaveCount(24);
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);
    await show(page).selectOption("Phone A (29)");
    const question = answer(page);
    await page.getByRole("button", { name: "Delete phone A's pictures" }).click();
    expect(await question).toBe("Delete all 29 pictures from phone A of this evening? This can't be undone.");
    await expect(thumbs(page)).toHaveCount(1);
    await page.locator(".training-thumb").first().click();
    await ask(page).click();
    await yes(page).click();
    await expect(page.getByText("No pictures yet.")).toBeVisible();
    await ctx.close();
  });

  test("asks on the page before deleting, and waits until the next picture is on the screen", async ({ browser }) => {
    const { ctx, page } = await open(browser, { width: 320, height: 568 });
    page.on("dialog", () => expect("a window of the browser").toBe("no window"));
    await lookAt(page);
    await page.locator(".training-thumb").first().click();
    const picture = page.locator(".training-large img");
    await expect(ask(page)).toBeEnabled();
    // Half out of view, the button must stay where it is too.
    await ask(page).evaluate((b) => scrollTo(0, scrollY + b.getBoundingClientRect().top - innerHeight + 24));
    const box = (await ask(page).boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(568);
    await page.mouse.click(box.x + 20, box.y + 10);
    const keep = page.getByRole("button", { name: "Keep" });
    await expect(keep).toBeFocused();
    await expect(page.getByText("Delete this picture? This can't be undone.")).toBeVisible();
    // Keep covers all of the button that was there: a double tap deletes nothing.
    const over = (await keep.boundingBox())!;
    expect([over.x, over.y]).toEqual([box.x, box.y]);
    expect(over.width).toBeGreaterThanOrEqual(box.width);
    expect(over.height).toBeGreaterThanOrEqual(box.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await noProblems(page, "question");
    await shot(page, "question-320x568");
    await keep.click();
    await expect(ask(page)).toBeFocused();
    await ask(page).dblclick();
    await expect(keep).toHaveCount(0);
    // Escape keeps it, wherever the focus is; only then it goes back. Another picture closes the question.
    await ask(page).click();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect(keep).toHaveCount(0);
    await expect(picture).toBeVisible();
    await ask(page).click();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(keep).toHaveCount(0);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("Score changed · 1 of 32")).toBeVisible();
    await expect(keep).toHaveCount(0);
    await expect(ask(page)).toBeEnabled();

    // The delete and the next picture take their time.
    let deleting!: () => void;
    let loading!: () => void;
    const [mayDelete, mayLoad] = [new Promise<void>((r) => (deleting = r)), new Promise<void>((r) => (loading = r))];
    await page.route("**/api/training/pictures/*", async (route) => {
      await (route.request().method() === "DELETE" ? mayDelete : mayLoad);
      await route.continue();
    });
    await ask(page).click();
    await yes(page).click();
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("Score changed · 1 of 32")).toBeVisible();
    deleting();
    await expect(page.getByText("Board not found · 1 of 31")).toBeVisible();
    await expect(ask(page)).toBeDisabled();
    await expect(picture).toHaveCount(0);
    // "Deleted." is out of the way.
    await expect(said(page)).toHaveText("Deleted.");
    const text = (await said(page).boundingBox())!;
    expect(text.x + text.width).toBeCloseTo(320 - 16, 0);
    expect(await said(page).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe("none");
    loading();
    await expect(picture).toBeVisible();
    await expect(ask(page)).toBeEnabled();
    await ctx.close();
  });

  test("comes back at the picture that was open last, also beyond the first 24", async ({ browser }) => {
    const { ctx, page } = await open(browser);
    await lookAt(page);
    await page.locator(".training-thumb").nth(23).click();
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("After a dart · 28 of 32")).toBeVisible();
    await page.getByRole("button", { name: "Back to pictures" }).click();
    await expect(page.locator(".training-thumb").nth(27)).toBeFocused();
    await expect(page.locator(".training-thumb").nth(27)).toBeInViewport();
    await expect(thumbs(page)).toHaveCount(32);
    await ctx.close();
  });

  test("says when a picture can't be loaded or deleted, and asks for the code when it no longer works", async ({
    browser,
  }) => {
    const { ctx, page } = await open(browser);
    await lookAt(page);
    await expect(thumbs(page)).toHaveCount(24);
    await ctx.setOffline(true);
    await page.locator(".training-thumb").first().click();
    await expect(page.getByText("This picture couldn't be loaded.")).toBeVisible();
    // It may be deleted without being seen.
    await ask(page).click();
    await yes(page).click();
    // The list couldn't be fetched again either.
    await expect(page.getByRole("alert")).toHaveText(
      "The server didn't answer. This may already be deleted. Check before you try again.Refresh",
    );
    await ctx.setOffline(false);
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(0);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".training-large img")).toBeVisible();
    await page.route("**/api/training/**", (route) => route.fulfill({ status: 401, json: { error: "No" } }));
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByLabel("Private code")).toBeVisible();
    await expect(page.locator("img")).toHaveCount(0);
    await ctx.close();
  });

  test("says when phones have stopped saving because the storage is full, and when nothing was deleted", async ({
    browser,
  }) => {
    const { ctx, page } = await open(browser, { width: 1280, height: 900 });
    const at = await playedRoom(page);
    const { key } = await addPhone();
    // Noise doesn't get smaller, so a few of these fill the 10 MB.
    const large = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1080;
      const c = canvas.getContext("2d")!;
      const noise = c.createImageData(1080, 1080);
      for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
      c.putImageData(noise, 0, 0);
      const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.8));
      return [...new Uint8Array(await blob.arrayBuffer())];
    });
    let status = 201;
    let n = 0;
    for (; status === 201; n++) status = await sendPicture(key, at, Uint8Array.from(large), { turn: n });
    expect(status).toBe(507);
    await page.goto(`${TRAINING_URL}/training`);
    await enter(page);
    await expect(page.getByRole("alert")).toHaveText(
      "The storage is full, so phones have stopped saving. Scoring goes on. Delete an evening to make room; download it first if you still need it.",
    );
    await noProblems(page, "full");
    await shot(page, "full-1280");

    await ctx.setOffline(true);
    // It can't fetch the list, so it doesn't even ask.
    await evenings(page)
      .getByRole("button", { name: /^Delete/ })
      .click();
    await expect(page.getByText("That didn't work. Nothing was deleted. Try again.")).toBeVisible();
    await expect(evenings(page)).toHaveCount(1);
    await ctx.setOffline(false);
    void answer(page);
    await evenings(page)
      .getByRole("button", { name: /^Delete/ })
      .click();
    await expect(page.getByText("No pictures yet.")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Evenings" })).toBeFocused();
    await ctx.close();
  });
});
