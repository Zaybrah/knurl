/** Whether a visitor's pictures may train the camera: the question, the switch and what goes to the server. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { trainingPhone } from "./training-phone";
import { asOwner, TRAINING_URL, trainingServer } from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ask-${name}.png` });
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
const AI = "Factory and Anthropic";
const PLAYS = { type: "game.start", config: { kind: "x01", players: ["Annemarie"], startScore: 501 } };
type Phone = Awaited<ReturnType<typeof trainingPhone>>;

/** A phone of somebody who was never here, between games. `person`: not a browser that a program runs. */
async function visitor(
  browser: Browser,
  { person = true, ...options }: { person?: boolean; viewport?: { width: number; height: number } } = {},
) {
  const p = await trainingPhone(browser, { playing: false, visitor: true, ...options });
  if (person) await p.ctx.addInitScript(() => Object.defineProperty(navigator, "webdriver", { get: () => false }));
  const asked: string[] = [];
  p.camera.on("request", (r) => {
    if (r.url().includes("/api/training")) asked.push(`${r.method()} ${new URL(r.url()).pathname.slice(13)}`);
  });
  return { ...p, asked };
}
const question = (p: Phone) => p.camera.getByTestId("ask-pictures");
const said = (p: Phone) => p.camera.getByTestId("pictures-answered");
const settings = (p: Phone) => p.camera.getByText("Camera settings", { exact: true }).click();
const toggle = (p: Phone) => p.camera.getByRole("switch", { name: "Save pictures and camera log" });
const theirs = async () => {
  const { visitors, evenings } = (await (await asOwner("GET")).json()) as {
    evenings: unknown[];
    visitors: { evenings: { id: string; pictures: number }[]; phones: { on: boolean }[] };
  };
  return { own: evenings.length, pictures: visitors.evenings.map((e) => e.pictures), phones: visitors.phones.length };
};

test.describe("asking a visitor", () => {
  let server: Awaited<ReturnType<typeof trainingServer>>;
  test.beforeEach(async () => {
    server = await trainingServer(2000, { TRAINING_ASK: "true", TRAINING_AI: AI });
  });
  test.afterEach(() => server.stop());

  test("a no sends nothing, and a yes under Camera settings saves only the square around the board", async ({
    browser,
  }) => {
    const p = await visitor(browser, { viewport: { width: 320, height: 568 } });
    await p.go();
    const top = async () => (await p.camera.locator(".camera-picture").boundingBox())!;
    const before = await top();
    await expect(question(p)).toBeVisible({ timeout: 15_000 });
    expect(await top()).toEqual(before);
    const [yes, no] = ["Yes", "No"].map((name) => question(p).getByRole("button", { name, exact: true }));
    const [a, b] = [(await yes!.boundingBox())!, (await no!.boundingBox())!];
    expect([a.width, a.height, a.y]).toEqual([b.width, b.height, b.y]);
    await question(p).scrollIntoViewIfNeeded();
    await expect(question(p)).toContainText(`So they also go to the makers of that service: ${AI}.`);
    await noProblems(p.camera, "question");
    await shot(p.camera, "question-320");
    // From its title to its buttons it's on a small screen at once.
    const end = (await no!.boundingBox())!;
    expect(end.y + end.height - (await question(p).getByRole("heading").boundingBox())!.y).toBeLessThan(568);
    const details = question(p).getByText("What is saved, who sees it and how long");
    await details.click();
    await expect(question(p)).toContainText(
      `the owner of this server, ${AI}. We don't know how long copies stay there`,
    );
    await details.evaluate((e) => e.scrollIntoView());
    await noProblems(p.camera, "details");
    await shot(p.camera, "details-320");
    await details.click();

    // A game goes first, and the question comes back only when it's quiet again.
    await p.remote(PLAYS);
    await expect(question(p)).toHaveCount(0);
    await p.remote({ type: "game.abandon" });
    await expect(question(p)).toBeVisible({ timeout: 15_000 });
    await p.camera.waitForTimeout(800);
    await no!.click();
    await expect(said(p)).toHaveText("This phone saves no pictures. You can change that under Camera settings.");
    await expect(said(p)).toBeFocused();
    await p.go(true);
    await p.camera.waitForTimeout(6000);
    await expect(question(p)).toHaveCount(0);
    expect(p.asked).toEqual([]);
    expect((await p.ctx.cookies()).length).toBe(0);

    await settings(p);
    await expect(toggle(p)).not.toBeChecked();
    await p.camera.getByTestId("training-panel").evaluate((e) => e.scrollIntoView());
    await expect(p.camera.getByTestId("training-panel")).toContainText(`they also go to ${AI}.`);
    await shot(p.camera, "switch-off-320");
    const yes2 = p.camera.waitForRequest((r) => r.url().endsWith("/phones/visitor"));
    await toggle(p).check();
    // What stood there goes along with it.
    expect((await yes2).postDataJSON()).toMatchObject({ told: { text: 3, ai: AI } });
    await p.remote(PLAYS);
    await expect(p.camera.getByTestId("saving-pictures")).toHaveText("Saving pictures");
    await expect
      .poll(
        async () => {
          await p.remote({ type: "throw", dart: { segment: "T20" } });
          return (await theirs()).pictures[0];
        },
        { timeout: 20_000, intervals: [2000] },
      )
      .toBeGreaterThan(0);
    expect(await theirs()).toMatchObject({ own: 0, phones: 1 });
    expect(p.sent.every(({ info }) => info.board !== null)).toBe(true);
    await p.camera.getByTestId("training-panel").evaluate((e) => e.scrollIntoView());
    await noProblems(p.camera, "on");
    await shot(p.camera, "switch-on-320");
    // There is no test evening for a visitor, nor a choice about training.
    await expect(p.camera.getByTestId("training-panel").getByRole("checkbox")).toHaveCount(0);
    await expect(p.camera.getByRole("switch", { name: /Test evening/ })).toHaveCount(0);
    await p.ctx.close();
  });

  test("a yes needs a connection, lasts, and can be taken back without what the browser kept", async ({ browser }) => {
    const p = await visitor(browser, { viewport: { width: 844, height: 390 } });
    await p.go();
    await expect(question(p)).toBeVisible({ timeout: 15_000 });
    await p.camera.waitForTimeout(800);
    await question(p).scrollIntoViewIfNeeded();
    await shot(p.camera, "question-844");
    const yes = question(p).getByRole("button", { name: "Yes", exact: true });
    await p.camera.route("**/api/training/**", (route) => route.abort());
    await yes.click();
    await expect(question(p).getByRole("alert")).toContainText("That didn't work, and nothing is saved.");
    await p.camera.unroute("**/api/training/**");
    await yes.click();
    await expect(said(p)).toHaveText(
      "This phone saves pictures during games. You can change that under Camera settings.",
    );
    await p.remote(PLAYS);
    await expect(p.camera.getByTestId("saving-pictures")).toHaveText("Saving pictures");
    await expect
      .poll(
        async () => {
          await p.remote({ type: "throw", dart: { segment: "T20" } });
          return (await theirs()).pictures[0];
        },
        { timeout: 20_000, intervals: [2000] },
      )
      .toBeGreaterThan(0);
    const [cookie] = await p.ctx.cookies(`${TRAINING_URL}/api/training`);
    expect(cookie).toMatchObject({ name: "knurl-phone", httpOnly: true, secure: true, sameSite: "Strict" });

    // As Safari does after a week without a visit. The page of this phone still finds what it sent.
    await p.camera.goto(`${TRAINING_URL}/privacy`);
    await p.camera.evaluate(() => localStorage.clear());
    await p.camera.goto(`${TRAINING_URL}/training/phone`);
    await expect(p.camera.getByText("Your earlier pictures and logs are still on the server,")).toBeVisible();
    await expect(p.camera.getByText("You can turn it on again under Camera settings")).toBeVisible();
    // The cookie turned nothing on.
    expect(await p.camera.evaluate(() => localStorage.getItem("knurl.training"))).toBeNull();
    await shot(p.camera, "phone-page");
    // Too often: they're still there, and it says so.
    const DELETE = "**/api/training/phone/pictures";
    await p.camera.route(DELETE, (route) => route.fulfill({ status: 429, json: { error: "Too many at once" } }));
    p.camera.on("dialog", (d) => void d.accept());
    await p.camera.getByRole("button", { name: "Delete everything from this phone" }).click();
    await expect(p.camera.getByRole("alert")).toContainText("are still on the server: this phone asked too often");
    expect((await theirs()).pictures).toHaveLength(1);
    await p.camera.unroute(DELETE);
    await p.camera.getByRole("button", { name: "Try again" }).click();
    await expect(
      p.camera.getByText(`Everything from it is deleted from the server. Copies at ${AI} aren't deleted.`),
    ).toBeVisible();
    expect((await theirs()).pictures).toEqual([]);
    expect(await p.ctx.cookies(`${TRAINING_URL}/api/training`)).toEqual([]);
    await p.ctx.close();
  });

  test("never asks in a browser that a program runs", async ({ browser }) => {
    const p = await visitor(browser, { person: false });
    await p.go();
    await p.camera.waitForTimeout(6500);
    await expect(question(p)).toHaveCount(0);
    expect(p.asked).toEqual([]);
    await p.ctx.close();
  });
});

test("a server that doesn't ask shows nothing of it, and hears nothing", async ({ browser }) => {
  const server = await trainingServer();
  try {
    const p = await visitor(browser);
    await p.go();
    await settings(p);
    await p.camera.waitForTimeout(6500);
    await expect(question(p)).toHaveCount(0);
    await expect(p.camera.getByTestId("training-panel")).toHaveCount(0);
    expect(p.asked).toEqual([]);
    await p.ctx.close();
  } finally {
    await server.stop();
  }
});
