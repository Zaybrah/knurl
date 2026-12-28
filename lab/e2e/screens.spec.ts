/** The screens with drawn boards only. SHOTS=<folder> saves pictures. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { drawnLab, type DrawnLab } from "./drawn-lab";

const PORT = Number(process.env.E2E_PORT ?? 18951);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const noProblems = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
};

let lab: DrawnLab;
test.beforeAll(async ({ browser }) => {
  lab = await drawnLab(browser, PORT);
});
test.afterAll(() => lab?.close());

const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 790 });
  await page.goto(lab.url);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "0.4.0 got more turns right, but that can be chance",
  );
});
test.afterEach(() => expect(errors).toEqual([]));

const lines = (page: Page) => page.locator(".turns tr.turn");

test("the results say which model is better, and why", async ({ page }) => {
  await expect(page.locator(".reason")).toHaveText(
    "It got 2 turns right that 0.3.0 got wrong, and 0.3.0 got none that 0.4.0 got wrong. " +
      "With 14 turns, only a big difference is certain.",
  );
  await expect(
    page.getByRole("img", { name: /^0\.4\.0: 10 of 14 turns right, 71%, between 45 and 88%$/ }),
  ).toBeVisible();
  await expect(page.getByRole("img", { name: /^0\.3\.0: 8 of 14 turns right/ })).toBeVisible();
  await expect(page.getByText("Darts that aren't there: 1 with 0.4.0, 2 with 0.3.0")).toBeVisible();
  await expect(page.getByText("Drawn boards, with made-up darts.")).toBeVisible();
  // The ranges are on the scale, and the page isn't wider than the window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await noProblems(page);
  await shot(page, "results-1440x790");
  await page.setViewportSize({ width: 1920, height: 950 });
  await shot(page, "results-1920x950");
  await page.screenshot({
    ...(process.env.SHOTS && { path: `${process.env.SHOTS}/results-whole.png` }),
    fullPage: true,
  });
});

test("the list shows what tells the models apart first, and can be filtered", async ({ page }) => {
  await expect(page.locator(".turns .group")).toHaveText(["Only 0.4.0 was right: 2", "Both wrong: 4"]);
  await expect(lines(page).first()).toContainText("Photo 7");
  await expect(lines(page).first()).toContainText("S20 for S5");
  await page.getByRole("button", { name: "Both wrong 4" }).click();
  await expect(page.locator(".filters")).toContainText("4 of 14 turns");
  await page.locator(".causes").getByRole("button", { name: "Isn't there" }).click();
  await expect(lines(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Both wrong: remove this filter" }).click();
  await page.locator(".causes").getByRole("button", { name: "Board not found" }).click();
  await expect(lines(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Only 0.4.0 2" }).click();
  await expect(page.getByText("No turns with these two together.")).toBeVisible();
  await page.getByRole("button", { name: "Show all wrong turns" }).click();
  await expect(lines(page)).toHaveCount(6);
  await page.getByRole("button", { name: "Two kinds of missed" }).click();
  await page.getByRole("button", { name: "Saw it, but didn't count it" }).click();
  await expect(lines(page)).toHaveCount(1);
  // All of the line is the link.
  await lines(page).first().locator("td").last().click({ force: true });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Photo 3");
});

test("one turn shows what went wrong, and the keys go through them", async ({ page }) => {
  await lines(page).first().click();
  const says = page.getByRole("status");
  await expect(says).toHaveText("0.3.0 took dart 2 for S20. 0.4.0 got this turn right.");
  const photo = page.getByRole("img", { name: /^Photo 7\. Thrown: T20, S5, S1\./ });
  await expect(photo).toBeVisible();
  const table = page.locator(".one-turn__table");
  await expect(table.locator("tr.is-chosen")).toContainText("S20 instead of S5, 6 mm off");
  await expect(table).toContainText("Marked by eye. photos/07.jpeg");
  await expect(table).toContainText("On the drawn board the cross stands where 0.4.0's wires put it.");
  // The wires show by themselves only where they say why.
  await expect(photo.locator(".wires polyline")).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Close-up of the chosen dart" }).locator(".wires polyline")).toHaveCount(
    52,
  );
  // All in view.
  for (const [width, height] of [
    [1920, 950],
    [1366, 650],
    [1440, 790],
  ] as const) {
    await page.setViewportSize({ width, height });
    const [scrolls, box] = await Promise.all([
      page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth]),
      page.locator(".one-turn__rows").boundingBox(),
    ]);
    expect(scrolls[0], `${width}x${height}`).toBeLessThanOrEqual(height);
    expect(scrolls[1], `${width}x${height}`).toBeLessThanOrEqual(width);
    const parts = (await page.locator(".one-turn__side").boundingBox())!;
    expect(box!.width, `${width}x${height}`).toBeCloseTo(parts.width, 0);
    // Room for its head and four lines, and what is below them is in view.
    const said = (await table.locator("> p").boundingBox())!;
    expect(parts.y + parts.height - box!.y - said.height, `${width}x${height}`).toBeGreaterThanOrEqual(5 * 40);
    expect(said.y + said.height, `${width}x${height}`).toBeLessThanOrEqual(parts.y + parts.height + 1);
    await shot(page, `turn-${width}x${height}`);
  }
  await noProblems(page);

  const signs = photo.locator(".mark");
  await expect(signs).toHaveCount(9);
  await page.keyboard.press("1");
  await expect(signs).toHaveCount(6);
  await page.keyboard.press("3");
  await expect(signs).toHaveCount(3);
  await page.keyboard.press("4");
  await expect(photo.locator(".wires polyline")).toHaveCount(26);
  await page.keyboard.down("0");
  await expect(signs).toHaveCount(0);
  await expect(photo.locator(".wires polyline")).toHaveCount(0);
  await page.keyboard.up("0");
  await expect(signs).toHaveCount(3);
  for (const key of ["1", "3", "4"]) await page.keyboard.press(key);
  await page.keyboard.press("ArrowDown");
  await expect(table.locator("tr.is-chosen")).toContainText("S1");
  // A press on a sign chooses that dart everywhere.
  await photo.locator("g[transform]").first().click({ force: true });
  await expect(table.locator("tr.is-chosen th")).toContainText("1");

  await page.keyboard.press("ArrowRight");
  await expect(says).toHaveText("0.3.0 missed dart 2. 0.4.0 got this turn right.");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Photo 3");
  await expect(table).toContainText("Missed. Too weak: 0.21");
  await expect(table).toContainText("S3, but there is no dart");
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(lines(page).filter({ hasText: "Photo 3" })).toHaveClass(/is-chosen/);
});

test("three signs on one spot, and a dart on the wall", async ({ page }) => {
  await page.getByRole("link", { name: "Photo 10" }).click();
  await expect(page.locator(".one-turn__table tr.is-chosen")).toContainText("S20 instead of T20, 3 mm off");
  await shot(page, "three-on-one-spot");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("status")).toHaveText("Both models saw a dart that isn't there.");
  // Both see it, so it's one line. It lies outside the crop, so the photo opens whole.
  await expect(page.locator(".one-turn__table tbody tr")).toHaveCount(3);
  await expect(page.locator(".one-turn__table tbody tr").last()).toContainText("–");
  await expect(page.locator(".one-turn__table")).toContainText("Miss, outside the board. There is no dart");
  await expect(page.getByRole("button", { name: "Whole photo" })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "on-the-wall");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".one-turn__table")).toContainText("Tip hidden. Saw nothing there");
  await expect(page.locator(".one-turn__table")).toContainText("Board not found");
  // It's the last one.
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
});

test("the list is where it was after a turn", async ({ page }) => {
  await page.getByRole("link", { name: /Drawn boards they know/ }).click();
  await expect(page.getByText("These figures come out too high.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("on boards it knows");
  await expect(page.locator("nav")).toContainText("300 turns. Too high");
  await noProblems(page);
  await shot(page, "boards-they-know");
  await expect(page.locator(".causes")).toContainText("most often: ");
  const line = lines(page).nth(40);
  await line.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(500);
  await line.click();
  await expect(page.getByRole("status")).not.toBeEmpty();
  // The board is in the labels of these.
  await expect(page.getByText("Nobody marked the board")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.goBack();
  await expect(line).toBeVisible();
  expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(5);
});

test("a locked set stays closed, and a model that hasn't looked has no figures", async ({ page }) => {
  await page.getByRole("link", { name: /Kept apart/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This set is locked.");
  await expect(lines(page)).toHaveCount(0);
  await page.getByRole("link", { name: /^Drawn board 14/ }).click();
  await page.getByLabel("Second").selectOption("0.2.0");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("0.2.0 hasn't looked at these photos yet.");
  await expect(page.getByRole("button", { name: "Let it look" })).toBeEnabled();
  await noProblems(page);
  await page.getByLabel("Second").selectOption("No second model");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("0.4.0 got 10 of 14 turns right");
  await expect(page.locator(".difference")).toHaveCount(0);
  await expect(page.locator(".turns .group").first()).toHaveText("Missed: 1");
});
