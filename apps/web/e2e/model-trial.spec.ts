/** A phone that tries another camera model, asked with a link from the owner. SHOTS=<folder> saves screenshots. */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";
import { trainingPhone } from "./training-phone";
import { asOwner, TRAINING_CODE, TRAINING_URL, trainingServer } from "./training-server";

const TRIAL = "knurl-darts-0.0.70.onnx";
const TRIAL_BEFORE = "knurl-darts-0.0.59.onnx";
const SHA = "153482f73060844b5c38f2a863914d75a46c7541d494e01179569c8dbec49327";
const PLAYS = { type: "game.start", config: { kind: "x01", players: ["Annemarie"], startScore: 501 } };
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/trial-${name}.png`, fullPage: true });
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

test.use({ actionTimeout: 10_000 });
let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer();
});
test.afterEach(() => server.stop());

/** A friend's phone with nothing on it, between games. `there`: whether the server has the file. */
async function friend(browser: Parameters<typeof trainingPhone>[0], there: boolean) {
  const p = await trainingPhone(browser, { playing: false, visitor: true, viewport: { width: 320, height: 568 } });
  const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true }));
  await p.ctx.route(`**/models/${TRIAL}`, (route) =>
    there
      ? route.fulfill({ status: 200, contentType: "application/octet-stream", body })
      : route.fulfill({ status: 404, json: { error: "Not found" } }),
  );
  // The stand-in isn't the real file, and the page checks that.
  await p.ctx.addInitScript((sum) => {
    const real = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (how, data) =>
      data.byteLength < 100_000 && data.byteLength > 300
        ? Promise.resolve(Uint8Array.from(sum.match(/../g)!, (h) => parseInt(h, 16)).buffer)
        : real(how, data);
  }, SHA);
  // A link only works on a phone, and this browser has a mouse.
  await p.ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => real(query.includes("hover: hover") ? "not all" : query);
  });
  const downloads: string[] = [];
  p.camera.on("request", (r) => {
    const name = /\/models\/(knurl-darts.*)$/.exec(r.url())?.[1];
    // The page also asks for the models of earlier versions, to free their room.
    if ((name === manifest.file || name === TRIAL) && r.method() === "GET") downloads.push(name);
  });
  const { token } = (await (await asOwner("POST", "/link")).json()) as { token: string };
  return { ...p, downloads, token };
}
const settings = (page: Page) => page.getByText("Camera settings", { exact: true }).click();
const line = (page: Page) => page.getByTestId("model-trial");

test("one link turns it on, the pictures name it, and going back downloads nothing", async ({ browser }) => {
  const p = await friend(browser, true);
  // This phone has the usual one already.
  await p.go();
  expect(p.downloads).toEqual([manifest.file]);

  await p.camera.goto(`${TRAINING_URL}/training/phone#${p.token}.trial`);
  await expect(p.camera.getByText("This phone then also tries a new camera model")).toBeVisible();
  await noProblems(p.camera, "asks");
  await shot(p.camera, "asks-320");
  await p.camera.getByRole("button", { name: "Yes, turn it on" }).click();
  await expect(p.camera.getByText(/It tries a new camera model until \w{3} \d+ \w+\./)).toBeVisible();
  await shot(p.camera, "on-320");
  // As on a phone that tries the one before this, since yesterday.
  const until = await p.camera.evaluate(async (url) => {
    await (await caches.open("knurl-models")).put(url, new Response("the trial before"));
    const until = Date.now() + 6 * 24 * 3_600_000;
    localStorage.setItem("knurl.modelTrial", JSON.stringify({ until }));
    return until;
  }, `/models/${TRIAL_BEFORE}`);
  const stored = () =>
    p.camera.evaluate(async () => (await (await caches.open("knurl-models")).keys()).map((r) => r.url));
  expect((await stored()).filter((url) => url.endsWith(TRIAL_BEFORE))).toHaveLength(1);
  await p.camera.getByRole("link", { name: "Go to Knurl" }).click();

  await p.go();
  expect(p.downloads).toEqual([manifest.file, TRIAL]);
  await expect.poll(async () => (await stored()).filter((url) => url.endsWith(TRIAL_BEFORE))).toEqual([]);
  expect(await p.camera.evaluate(() => localStorage.getItem("knurl.modelTrial"))).toBe(JSON.stringify({ until }));
  await settings(p.camera);
  await expect(line(p.camera)).toContainText("This phone tries a new camera model until");
  await line(p.camera).scrollIntoViewIfNeeded();
  await noProblems(p.camera, "tries it");
  await shot(p.camera, "settings-320");
  await p.remote(PLAYS);
  await expect(p.camera.getByTestId("saving-pictures")).toHaveText("Saving pictures");
  await expect
    .poll(
      async () => {
        await p.remote({ type: "throw", dart: { segment: "T20" } });
        return p.sent.length;
      },
      { timeout: 20_000, intervals: [2000] },
    )
    .toBeGreaterThan(0);
  expect(p.sent.map(({ info }) => info.model)).toEqual(p.sent.map(() => TRIAL));

  const back = line(p.camera).getByRole("button", { name: "Back to the usual one" });
  await expect(back).toBeDisabled();
  await p.remote({ type: "game.abandon" });
  await back.click();
  await expect(p.camera.getByTestId("detector-status")).toHaveText("Board found", { timeout: 30_000 });
  await settings(p.camera);
  await expect(line(p.camera)).toHaveCount(0);
  expect(p.downloads).toEqual([manifest.file, TRIAL]);
  await expect.poll(async () => (await stored()).filter((url) => url.endsWith(TRIAL))).toEqual([]);
  await p.ctx.close();
});

test("without the file the phone counts with the usual one, and says so", async ({ browser }) => {
  const p = await friend(browser, false);
  await p.camera.goto(`${TRAINING_URL}/training/phone#${p.token}.trial`);
  await p.camera.getByRole("button", { name: "Yes, turn it on" }).click();
  await p.camera.getByRole("link", { name: "Go to Knurl" }).click();
  await p.go();
  expect(p.downloads).toEqual([TRIAL, manifest.file]);
  await expect(p.camera.getByText("The new camera model didn't work, so this phone uses the usual one.")).toBeVisible();
  await settings(p.camera);
  await expect(line(p.camera)).toContainText("couldn't be downloaded");
  await shot(p.camera, "failed-320");
  await line(p.camera).getByRole("button", { name: "Stop the trial" }).click();
  await expect(line(p.camera)).toHaveCount(0);

  // The phone is on already, so for it the link is only that question.
  await p.camera.goto(`${TRAINING_URL}/training/phone#${p.token}.trial`);
  await expect(p.camera.getByText("The owner of this server asks you to try a new camera model")).toBeVisible();
  await noProblems(p.camera, "on already");
  await shot(p.camera, "on-already-320");
  await p.camera.getByRole("button", { name: "Try the new camera model" }).click();
  await expect(p.camera.getByText(/It tries a new camera model until/)).toBeVisible();

  // The owner can't ask for it either.
  await p.helper.goto(`${TRAINING_URL}/training`);
  await p.helper.getByLabel("Private code").fill(TRAINING_CODE);
  await p.helper.getByRole("button", { name: "Continue" }).click();
  await expect(p.helper.getByRole("button", { name: "Make a link" })).toBeVisible();
  await expect(p.helper.getByLabel("With the new camera model, for a week")).toHaveCount(0);
  await p.ctx.unroute(`**/models/${TRIAL}`);
  await p.ctx.route(`**/models/${TRIAL}`, (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream" }),
  );
  await p.helper.reload();
  await p.helper.getByLabel("Private code").fill(TRAINING_CODE);
  await p.helper.getByRole("button", { name: "Continue" }).click();
  await p.helper.getByLabel("With the new camera model, for a week").check();
  await p.helper.getByTestId("training-link").scrollIntoViewIfNeeded();
  await shot(p.helper, "owner-choice");
  await p.helper.getByRole("button", { name: "Make a link" }).click();
  await expect(p.helper.getByText("That phone then also tries the new camera model, for a week.")).toBeVisible();
  await p.ctx.close();
});
