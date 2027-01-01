/**
 * A phone that is turned on with a link: the part of /training where the owner makes one, and /training/phone, where
 * someone reads it and says yes. SHOTS=<folder> saves screenshots.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  addPhone,
  asOwner,
  drawnPicture,
  playedRoom,
  sendLog,
  sendPicture,
  TRAINING_CODE,
  TRAINING_URL,
  trainingServer,
} from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/link-${name}.png`, fullPage: true });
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
/** Answers the next question, and returns what it was. */
const answer = (page: Page, yes = true) =>
  new Promise<string>((resolve) =>
    page.once("dialog", (d) => {
      resolve(d.message());
      void (yes ? d.accept() : d.dismiss());
    }),
  );
const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
const makeLink = async () => ((await (await asOwner("POST", "/link")).json()) as { token: string }).token;
interface Phone {
  id: number;
  on: boolean;
  link: boolean;
  allows: boolean;
  strict: boolean;
  pictures: number;
}
const phones = async () => ((await (await asOwner("GET")).json()) as { phones: Phone[] }).phones;

let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer(10);
});
test.afterEach(() => server.stop());

const NARROW = { width: 320, height: 568 };
const PHONE = { width: 390, height: 844 };
const PC = { width: 1280, height: 900 };
async function open(browser: Browser, path: string, viewport = PHONE, more: { userAgent?: string } = {}) {
  const phone = viewport.width < 720;
  const ctx = await browser.newContext({
    ...{ viewport, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, serviceWorkers: "block", ...more },
  });
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.goto(`${TRAINING_URL}${path}`);
  return { ctx, page, asked };
}
/** The owner's page, with the code in it. */
async function owner(browser: Browser, viewport = PC) {
  const o = await open(browser, "/privacy", viewport);
  await o.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  const enter = async () => {
    await o.page.goto(`${TRAINING_URL}/training`);
    await o.page.getByLabel("Private code").fill(TRAINING_CODE);
    await o.page.getByRole("button", { name: "Continue" }).click();
    await expect(o.page.getByRole("heading", { name: "Evenings" })).toBeVisible();
  };
  await enter();
  return { ...o, enter, link: o.page.getByTestId("training-link"), said: o.page.getByTestId("training-said") };
}
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test("the owner makes a link that is seen once, replaces it and cancels it", async ({ browser }) => {
  const o = await owner(browser);
  const { page, link, said } = o;
  await expect(link.getByText("Your private code isn't needed there")).toBeVisible();
  await link.getByRole("button", { name: "Make a link" }).click();
  await expect(link.getByRole("img", { name: "QR code of the link for one phone" })).toBeVisible();
  // With the year when that is in the next one.
  await expect(link).toContainText(/It works for one phone, until \w{3} \d+ \w+( \d{4})?, \d\d:\d\d\./);
  await link.getByRole("button", { name: "Copy link" }).click();
  await expect(link.getByText("Link copied.")).toBeVisible();
  // Side by side, and as wide as their text.
  const [copy, cancel] = await Promise.all(
    ["Copy link", "Cancel this link"].map((name) => link.getByRole("button", { name }).boundingBox()),
  );
  expect([cancel!.y, Math.round(cancel!.x - copy!.x - copy!.width)]).toEqual([copy!.y, 8]);
  const first = await copied(page);
  expect(first).toMatch(new RegExp(`^${TRAINING_URL}/training/phone#[\\w-]{43}$`));
  await noProblems(page, "a link");
  await shot(page, "owner-made-1280");
  await page.setViewportSize(NARROW);
  await noProblems(page, "a link on a narrow page");
  await link.scrollIntoViewIfNeeded();
  await shot(page, "owner-made-320");
  await page.setViewportSize(PC);

  // After a reload nobody can see it any more.
  await o.enter();
  await expect(link).toContainText(/A link is waiting to be used\. It works until \w{3} \d+ \w+( \d{4})?, \d\d:\d\d\./);
  await shot(page, "owner-waiting-1280");
  const alsoTries = "That phone then also tries the new camera model, for a week.";
  await expect(link).not.toContainText(alsoTries);
  await asOwner("POST", "/link", { tries: true });
  await o.enter();
  await expect(link).toContainText("A link is waiting to be used.");
  // There is no other model to try now.
  await expect(link).not.toContainText(alsoTries);
  const trial = { file: "knurl-darts-0.0.59.onnx", url: "/models/knurl-darts-0.0.59.onnx" };
  await o.ctx.route(`**${trial.url}`, (route) => route.fulfill({ status: 200 }));
  await o.ctx.addInitScript((model) => void Object.assign(globalThis, { knurlTrial: model }), trial);
  await o.enter();
  await expect(link).toContainText(alsoTries);
  await shot(page, "owner-waiting-trial-1280");
  await link.getByRole("button", { name: "Make a new link" }).click();
  await expect(said).toHaveText("The link from before doesn't work any more.");
  await link.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(() => copied(page)).not.toBe(first);
  await link.getByRole("button", { name: "Cancel this link" }).click();
  await expect(said).toHaveText("The link doesn't work any more.");
  await expect(link.getByRole("button", { name: "Make a link" })).toBeVisible();
  // Its secret is in no address that was asked for.
  const secrets = [first.split("#")[1]!];
  expect(o.asked.filter((url) => secrets.some((s) => url.includes(s)))).toEqual([]);
  await o.ctx.close();
});

test("someone reads it, says yes, and the owner sees the phone", async ({ browser }) => {
  const o = await owner(browser);
  await o.link.getByRole("button", { name: "Make a link" }).click();
  await o.link.getByRole("button", { name: "Copy link" }).click();
  await expect(o.link.getByText("Link copied.")).toBeVisible();
  const url = await copied(o.page);
  const secret = url.split("#")[1]!;

  const f = await open(browser, url.slice(TRAINING_URL.length), NARROW);
  await expect(f.page.getByRole("heading", { name: "Help improve the camera" })).toBeVisible();
  await expect(f.page.getByText(`It goes to ${new URL(TRAINING_URL).host}.`, { exact: false })).toBeVisible();
  const allow = f.page.getByLabel("My pictures and logs may also be used to train the camera", { exact: false });
  await expect(allow).not.toBeChecked();
  await noProblems(f.page, "the question");
  await shot(f.page, "asks-320");
  // The check of the browser stands right above the buttons.
  const top = async (l: ReturnType<Page["getByText"]>) => (await l.boundingBox())!.y;
  const check = f.page.getByText("First check that this is the browser you play in", { exact: false });
  const yes = f.page.getByRole("button", { name: "Yes, turn it on" });
  expect(await top(check)).toBeGreaterThan(await top(allow));
  expect(await top(yes)).toBeGreaterThan(await top(check));
  await f.page.setViewportSize(PHONE);
  await shot(f.page, "asks-390");
  await yes.click();
  await expect(f.page.getByRole("heading", { name: "This phone is on" })).toBeFocused();
  await expect(allow).not.toBeChecked();
  expect(new URL(f.page.url()).hash).toBe("");
  expect(await kept(f.page)).not.toContain(secret);
  await noProblems(f.page, "on");
  await shot(f.page, "on-390");
  expect(f.asked.filter((asked) => asked.includes(secret))).toEqual([]);
  expect(await phones()).toMatchObject([{ on: true, link: true, allows: false }]);

  await expect(o.said).toHaveText("The link was used: a phone was added.", { timeout: 15_000 });
  await expect(o.link.getByRole("button", { name: "Make a link" })).toBeVisible();
  const row = o.page.getByTestId("training-phone");
  await expect(row.getByRole("heading")).toHaveText(/^Added .+ · with a link$/);
  await expect(row).toContainText("Its user only allows testing, so nothing from it is used for training now.");
  await allow.check();
  await expect(f.page.getByText("Saved.", { exact: true })).toBeVisible();
  await o.enter();
  await expect(row).toContainText("Its user also allows training.");
  await allow.uncheck();
  await expect(
    f.page.getByText("Saved. Your pictures and logs are now only for testing", { exact: false }),
  ).toBeVisible();
  await noProblems(f.page, "a no");
  await shot(f.page, "no-390");
  await allow.check();
  await expect(f.page.getByText("Saved.", { exact: true })).toBeVisible();
  await shot(o.page, "owner-phones-1280");

  // It stays his own place, without a link and without a room.
  await f.page.goto(`${TRAINING_URL}/training/phone`);
  const turn = (saving: boolean) =>
    f.page.evaluate((on) => {
      const mine = JSON.parse(localStorage.getItem("knurl.training")!) as object;
      localStorage.setItem("knurl.training", JSON.stringify({ ...mine, saving: on }));
    }, saving);
  await turn(false);
  await f.page.reload();
  await expect(f.page.getByRole("heading", { name: "Saving is off" })).toBeVisible();
  await expect(f.page.getByText("This phone saves nothing now.", { exact: false })).toBeVisible();
  await shot(f.page, "saving-off-390");
  await turn(true);
  await f.page.reload();
  await expect(f.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  await expect(allow).toBeChecked();
  const question = answer(f.page);
  await f.page.getByRole("button", { name: "Stop", exact: true }).click();
  expect(await question).toBe(
    "Stop on this phone? What hasn't been sent is deleted. What was already sent stays on the server.",
  );
  await expect(f.page.getByText("Nothing new is saved. To turn it on again, ask for a new link.")).toBeVisible();
  // It never sent anything, so there is nothing to delete, and no key to keep for that.
  await expect(f.page.getByText("Nothing from this phone is on the server any more.")).toBeVisible();
  await expect(f.page.getByRole("button", { name: "Delete everything from this phone" })).toHaveCount(0);
  expect(await kept(f.page)).not.toContain("knurl.training");
  await shot(f.page, "stopped-390");
  await f.page.reload();
  await expect(
    f.page.getByText("This phone is off. To turn it on, ask the owner of this server for a link."),
  ).toBeVisible();
  await f.ctx.close();
  await o.ctx.close();
});

/** Someone's phone that is on, with pictures and a log that it sent. */
async function turnedOn(browser: Browser) {
  const token = await makeLink();
  const f = await open(browser, `/training/phone#${token}`);
  await f.page.getByRole("button", { name: "Yes, turn it on" }).click();
  await expect(f.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  const { key } = await f.page.evaluate(() => JSON.parse(localStorage.getItem("knurl.training")!) as { key: string });
  const helper = await f.ctx.newPage();
  const at = await playedRoom(helper);
  for (const turn of [0, 1]) expect(await sendPicture(key, at, await drawnPicture(helper, "test"), { turn })).toBe(201);
  expect(await sendLog(key, at)).toBe(201);
  await helper.close();
  return { ...f, key, at, token };
}

const COPIES = "The owner can still have copies on a computer.";
const LEFT = "Your earlier pictures and logs are still on the server, until you or the owner deletes them.";
const DELETE =
  "Delete all pictures and logs from this phone? This can't be undone. Copies on the owner's computer aren't deleted at once. Copies that others have aren't deleted.";
/** Presses the button of a phone that is off, and says yes. */
async function deleteAll(page: Page, name = "Delete everything from this phone", text = DELETE) {
  const question = answer(page);
  await page.getByRole("button", { name }).click();
  expect(await question).toBe(text);
  await expect(
    page.getByText("Everything from it is deleted from the server. Copies that others have aren't deleted."),
  ).toBeVisible();
}
const evenings = async () =>
  ((await (await asOwner("GET")).json()) as { evenings: { id: string; pictures: number }[] }).evenings;
const fetchEvenings = async () => {
  for (const { id } of await evenings()) await (await asOwner("GET", `/evenings/${id}/file`)).arrayBuffer();
};

test("a phone that was stopped still says what is left, and deletes it", async ({ browser }) => {
  const f = await turnedOn(browser);
  const question = answer(f.page);
  await f.page.getByRole("button", { name: "Stop", exact: true }).click();
  await question;
  await expect(f.page.getByRole("heading", { name: "This phone is off" })).toBeFocused();
  // Also with the link that it was turned on with, which is used by now.
  await f.page.goto(`${TRAINING_URL}/privacy`);
  await f.page.goto(`${TRAINING_URL}/training/phone#${f.token}`);
  await expect(f.page.getByText(LEFT)).toBeVisible();
  await expect(f.page.getByText("Nothing new is saved. To turn it on again, ask for a new link.")).toBeVisible();
  await noProblems(f.page, "stopped");
  await shot(f.page, "off-390");
  await f.page.setViewportSize(NARROW);
  await noProblems(f.page, "stopped on a narrow page");
  await shot(f.page, "off-320");
  // Nobody downloaded anything.
  await deleteAll(f.page);
  await expect(f.page.getByText(COPIES, { exact: false })).toHaveCount(0);
  await shot(f.page, "deleted-no-copies-320");
  expect([await phones(), await evenings()]).toEqual([[], []]);
  expect(await kept(f.page)).not.toContain("knurl.training");
  await f.ctx.close();
});

test("a phone that the owner removed says so, on its page and on the camera page, and deletes what it sent", async ({
  browser,
}) => {
  const f = await turnedOn(browser);
  await fetchEvenings();
  await asOwner("DELETE", `/phones/${(await phones())[0]!.id}`);
  // Someone who taps sees the switch without opening the settings.
  await f.page.evaluate(() => localStorage.setItem("knurl.cameraSource", "manual"));
  await f.page.goto(`${TRAINING_URL}/r/${f.at.room}/camera`);
  const panel = f.page.getByTestId("training-panel");
  await expect(panel.getByRole("status")).toHaveText(
    "This phone is off. The owner of this server turned it off, so nothing new is saved. You can still delete what was saved.",
  );
  await expect(panel.getByRole("switch")).toHaveCount(0);
  await expect(panel).not.toContainText(/While you score|waiting/);
  const toPage = (await panel.getByRole("link", { name: "Go to the page of this phone" }).boundingBox())!;
  expect(toPage.height).toBeGreaterThanOrEqual(48);
  await noProblems(f.page, "removed, on the camera page");
  await shot(f.page, "removed-camera-390");
  await panel.getByRole("link", { name: "Go to the page of this phone" }).click();
  await expect(f.page.getByRole("heading", { name: "This phone is off" })).toBeVisible();
  await expect(
    f.page.getByText("The owner of this server turned it off, so nothing new is saved.", { exact: false }),
  ).toBeVisible();
  await expect(f.page.getByText(LEFT)).toBeVisible();
  await shot(f.page, "removed-390");
  await deleteAll(f.page);
  await expect(f.page.getByText(COPIES, { exact: false })).toBeVisible();
  expect([await phones(), await evenings()]).toEqual([[], []]);
  await f.ctx.close();
});

test("a phone can still have its copies deleted after the owner made room on the server", async ({ browser }) => {
  const f = await turnedOn(browser);
  await fetchEvenings();
  await asOwner("DELETE", "/pictures");
  const question = answer(f.page);
  await f.page.getByRole("button", { name: "Stop", exact: true }).click();
  await question;
  await expect(
    f.page.getByText("Nothing from this phone is on the server any more, but the owner can still have copies", {
      exact: false,
    }),
  ).toBeVisible();
  await noProblems(f.page, "only copies");
  await shot(f.page, "only-copies-390");
  // The owner has nothing to do with it here.
  const o = await owner(browser);
  await expect(o.page.getByTestId("training-phone")).toHaveCount(0);
  await o.ctx.close();
  await deleteAll(
    f.page,
    "Delete the fetched copies",
    "Delete the copies that were fetched automatically? They go the next time that happens. This can't be undone. Copies that others have aren't deleted.",
  );
  await expect(f.page.getByText(COPIES, { exact: false })).toBeVisible();
  const { gone } = (await (await asOwner("GET")).json()) as { gone: { takenBack: unknown[] }[] };
  expect(gone).toMatchObject([{ takenBack: [{ times: 1 }] }]);
  await f.ctx.close();
});

test("a phone with a new link is the same phone, so it deletes everything from before too", async ({ browser }) => {
  const f = await turnedOn(browser);
  const question = answer(f.page);
  await f.page.getByRole("button", { name: "Stop", exact: true }).click();
  await question;
  await expect(f.page.getByText(LEFT)).toBeVisible();
  await f.page.goto(`${TRAINING_URL}/privacy`);
  await f.page.goto(`${TRAINING_URL}/training/phone#${await makeLink()}`);
  await expect(
    f.page.getByText("This phone was on before. Your choice about training also counts for what it sent then."),
  ).toBeVisible();
  await noProblems(f.page, "asks a phone that was on before");
  await shot(f.page, "asks-again-390");
  await f.page.getByRole("button", { name: "Yes, turn it on" }).click();
  await expect(f.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  expect(await phones()).toMatchObject([{ on: true, pictures: 2 }]);
  const all = answer(f.page);
  await f.page.getByRole("button", { name: "Stop and delete everything" }).click();
  await all;
  await expect(
    f.page.getByText("Everything from it is deleted from the server. Copies that others have aren't deleted."),
  ).toBeVisible();
  expect([await phones(), await evenings()]).toEqual([[], []]);
  await f.ctx.close();
});

test("says nothing of a phone when a link was cancelled on another device", async ({ browser }) => {
  const o = await owner(browser);
  await o.link.getByRole("button", { name: "Make a link" }).click();
  await expect(o.link.getByRole("button", { name: "Cancel this link" })).toBeVisible();
  await asOwner("DELETE", "/link");
  await expect(o.link.getByRole("button", { name: "Make a link" })).toBeVisible({ timeout: 15_000 });
  await expect(o.said).toHaveText("");
  await o.ctx.close();
});

test("deletes everything of the phone, and tries again after a lost connection", async ({ browser }) => {
  const f = await turnedOn(browser);
  await f.page.route("**/api/training/phone**", (route) => route.abort());
  const question = answer(f.page);
  await f.page.getByRole("button", { name: "Stop and delete everything" }).click();
  expect(await question).toBe(
    "Stop, and delete all pictures and logs from this phone, also the ones already sent? This can't be undone. Copies on the owner's computer aren't deleted at once. Copies that others have aren't deleted.",
  );
  await expect(f.page.getByRole("alert")).toHaveText(
    "Its pictures and logs aren't deleted yet: the server didn't answer. Try again.",
  );
  await noProblems(f.page, "not deleted");
  await shot(f.page, "not-deleted-390");
  expect(await phones()).toMatchObject([{ pictures: 2 }]);
  // It is off all the same, and a reload doesn't forget what is still to do.
  await f.page.reload();
  await expect(f.page.getByRole("heading", { name: "This phone is off" })).toBeVisible();
  await f.page.unroute("**/api/training/phone**");
  await f.page.getByRole("button", { name: "Try again" }).click();
  await expect(
    f.page.getByText("Everything from it is deleted from the server. Copies that others have aren't deleted."),
  ).toBeVisible();
  // The answer got lost at first, so the page doesn't know whether there are copies.
  await expect(f.page.getByText(COPIES, { exact: false })).toBeVisible();
  await noProblems(f.page, "deleted");
  await shot(f.page, "deleted-390");
  expect(await phones()).toEqual([]);
  expect(((await (await asOwner("GET")).json()) as { evenings: unknown[] }).evenings).toEqual([]);
  expect(await kept(f.page)).not.toContain("knurl.training");
  await f.ctx.close();
});

const says = async (ctx: BrowserContext, page: Page, text: string, name: string) => {
  await expect(page.getByText(text)).toBeVisible();
  await expect(page.getByRole("button", { name: "Yes, turn it on" })).toHaveCount(0);
  await noProblems(page, name);
  await shot(page, name);
  await ctx.close();
};

test("says when a link doesn't work, when there is none, and on a PC", async ({ browser }) => {
  const old = await makeLink();
  const token = await makeLink();
  const OLD = "This link doesn't work any more. Ask for a new one.";
  let f = await open(browser, `/training/phone#${old}`);
  await says(f.ctx, f.page, OLD, "old-link");
  f = await open(browser, "/training/phone");
  await says(f.ctx, f.page, "This phone is off. To turn it on, ask the owner of this server for a link.", "no-link");
  f = await open(browser, `/training/phone#${token}`, PC);
  await says(f.ctx, f.page, "Open this link on the phone that you use as the camera.", "on-a-pc");
  // None of that used it up, and neither does a no.
  f = await open(browser, `/training/phone#${token}`);
  await f.page.getByRole("button", { name: "No, thanks" }).click();
  await says(f.ctx, f.page, "Nothing was turned on. You can close this page.", "declined");
  // Someone else is first, while this page is open.
  f = await open(browser, `/training/phone#${token}`);
  const other = await open(browser, `/training/phone#${token}`);
  await other.page.getByRole("button", { name: "Yes, turn it on" }).click();
  await expect(other.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  await f.page.getByRole("button", { name: "Yes, turn it on" }).click();
  await says(f.ctx, f.page, OLD, "used-by-another");
  // This phone is on already: another link stays unused.
  const unused = await makeLink();
  await other.page.goto(`${TRAINING_URL}/privacy`);
  await other.page.goto(`${TRAINING_URL}/training/phone#${unused}`);
  await expect(other.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  expect(((await (await asOwner("GET")).json()) as { link: unknown }).link).not.toBeNull();
  await other.ctx.close();
  expect(await phones()).toHaveLength(1);
});

test("loses no link when the answer gets lost, and says so inside another app", async ({ browser }) => {
  const token = await makeLink();
  const f = await open(browser, `/training/phone#${token}`, PHONE, {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 WhatsApp/2.25.1",
  });
  await expect(f.page.getByRole("alert")).toHaveText(
    "This page is open inside another app, such as WhatsApp. Copy the link, and open it in the browser you play in.",
  );
  // Then copying is what to do, and before anything else.
  const top = async (l: Locator) => (await l.boundingBox())!.y;
  const copy = f.page.getByRole("button", { name: "Copy link" });
  expect(await top(copy)).toBeLessThan(
    await top(f.page.getByText("Knurl's camera counts darts by itself", { exact: false })),
  );
  await expect(f.page.getByText("First check that this is the browser", { exact: false })).toHaveCount(0);
  await expect(f.page.getByRole("button", { name: "Copy link" })).toHaveClass(/k-btn--primary/);
  await expect(f.page.getByRole("button", { name: "Yes, turn it on" })).not.toHaveClass(/k-btn--primary/);
  await noProblems(f.page, "inside another app");
  await shot(f.page, "in-app-390");
  const allow = f.page.getByLabel("My pictures and logs may also be used to train the camera", { exact: false });
  await allow.check();
  // The server does it, and the answer never comes.
  await f.page.route("**/api/training/phones/link", async (route) => {
    await route.fetch();
    await route.abort();
  });
  const yes = f.page.getByRole("button", { name: "Yes, turn it on" });
  await yes.click();
  await expect(f.page.getByText("The server didn't answer. Try again.")).toBeVisible();
  await expect(allow).toBeChecked();
  expect(await phones()).toHaveLength(1);
  await f.page.unroute("**/api/training/phones/link");
  // Also after a reload, although the link was used by then.
  await yes.click();
  await expect(f.page.getByRole("heading", { name: "This phone is on" })).toBeVisible();
  await expect(allow).toBeChecked();
  expect(await phones()).toMatchObject([{ on: true, allows: true }]);
  await f.ctx.close();
});

test("marks a phone as only for testing, and names the logs with the pictures", async ({ browser }) => {
  const f = await turnedOn(browser);
  const own = await addPhone();
  expect(await sendPicture(own.key, f.at, await drawnPicture(f.page, "own"))).toBe(201);
  const o = await owner(browser, NARROW);
  const evening = o.page.getByTestId("training-evening");
  await expect(evening).toContainText("3 pictures · 1 MB · log 1 MB · phones A and B · no log from phone B");
  await expect(evening).toContainText("Phone A: only for testing");
  await noProblems(o.page, "an evening with a log");
  await shot(o.page, "owner-evening-320");
  const row = (i: number) => o.page.getByTestId("training-phone").nth(i);
  const only = (i: number) => row(i).getByLabel("Only for testing: never train on these", { exact: false });
  // His own choice, also while the user of that phone only allows testing.
  await expect(only(0)).not.toBeChecked();
  await only(0).check();
  await expect(o.said).toHaveText("Saved.");
  await expect(only(0)).toBeChecked();
  await only(0).uncheck();
  await expect(only(0)).not.toBeChecked();
  await expect(evening).toContainText("Phone A: only for testing");
  await only(1).check();
  await expect(evening).toContainText("Phones A and B: only for testing");
  await expect(evening.getByLabel("Test only: never train on these")).toBeEnabled();
  await expect(evening.getByLabel("Test only: never train on these")).not.toBeChecked();
  const question = answer(o.page, false);
  await row(0)
    .getByRole("button", { name: /^Delete its pictures and logs/ })
    .click();
  expect(await question).toMatch(/^Delete all 2 pictures and the logs from the phone added /);
  await f.ctx.close();
  await o.ctx.close();
});

test("its user can also change his mind about training on the camera page", async ({ browser }) => {
  const f = await turnedOn(browser);
  await f.page.evaluate(() => localStorage.setItem("knurl.cameraSource", "manual"));
  await f.page.setViewportSize(NARROW);
  await f.page.goto(`${TRAINING_URL}/r/${f.at.room}/camera`);
  const allow = f.page.getByLabel("Also use them to train the camera");
  await expect(allow).not.toBeChecked();
  // The box only changes once the server knows.
  await allow.click();
  await expect(f.page.getByTestId("training-said-about-training")).toHaveText("Saved.");
  await expect(allow).toBeChecked();
  expect(await phones()).toMatchObject([{ allows: true }]);
  await allow.click();
  await expect(f.page.getByTestId("training-said-about-training")).toHaveText(
    /^Saved\. Your pictures and logs are now only for testing/,
  );
  await expect(allow).not.toBeChecked();
  expect(await phones()).toMatchObject([{ allows: false }]);
  // Right under the box, and not below everything else.
  const tops = await Promise.all(
    [
      allow,
      f.page.getByTestId("training-said-about-training"),
      f.page.getByRole("button", { name: /^Delete this phone/ }),
    ].map(async (e) => (await e.boundingBox())!.y),
  );
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await noProblems(f.page, "his choice on the camera page");
  await shot(f.page, "camera-choice-320");
  await f.ctx.close();
});
