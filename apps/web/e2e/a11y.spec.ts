import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

/**
 * Accessibility checks with axe on the main screens: WCAG 2.1 A and AA rules, failing on serious and
 * critical findings. Exceptions are listed in EXCEPTIONS, each with its reason.
 */
const EXCEPTIONS: Record<string, string> = {};
/**
 * Rules axe marks experimental, which the WCAG tags don't turn on, checked on every screen as well.
 * label-content-name-mismatch: a control's name starts with its visible text, so speech input can target it.
 */
const EXPERIMENTAL = ["label-content-name-mismatch"];

const findings: string[] = [];
/** Moderate and minor findings: logged, not failed on. */
const lesser: string[] = [];

async function audit(page: Page, screen: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .disableRules(Object.keys(EXCEPTIONS))
    .analyze();
  const experimental = await new AxeBuilder({ page }).withRules(EXPERIMENTAL).analyze();
  for (const v of [...result.violations, ...experimental.violations]) {
    if (v.impact !== "serious" && v.impact !== "critical") {
      lesser.push(`${screen}: ${v.id} (${v.impact}, ${v.nodes.length})`);
      continue;
    }
    for (const n of v.nodes)
      findings.push(
        `${screen}: ${v.id} (${v.impact}) ${n.target.join(" ")} :: ${n.failureSummary?.replace(/\s+/g, " ").slice(0, 300)}`,
      );
  }
}

async function typeDarts(remote: Page, darts: string[]) {
  const input = remote.getByLabel("Type a dart");
  if (!(await input.isVisible())) await remote.getByText("Type a dart").click();
  for (const d of darts) {
    await input.fill(d);
    await remote.getByRole("button", { name: "Enter" }).click();
  }
  if (await input.isVisible()) await remote.getByText("Type a dart").click();
}

test("the main screens pass the accessibility checks", async ({ browser }) => {
  test.setTimeout(180_000);
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneCtx.newPage();
  await phone.goto("/");
  await expect(phone.getByRole("button", { name: "Create a room" })).toBeVisible();
  await audit(phone, "landing");
  await phone.goto("/join");
  await expect(phone.getByRole("heading").first()).toBeVisible();
  await audit(phone, "join");
  await phone.goto("/privacy");
  await expect(phone.getByRole("heading").first()).toBeVisible();
  await audit(phone, "privacy");

  const tvCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const tv = await tvCtx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await expect(tv.getByTestId("room-code")).toHaveText(code);
  await audit(tv, "tv lobby");
  await tv.getByRole("button", { name: "or set one up here" }).click();
  await expect(tv.getByRole("button", { name: "Start game" })).toBeEnabled();
  await audit(tv, "tv setup");
  await tv.getByRole("button", { name: "Cancel" }).click();

  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await audit(phone, "remote setup");
  await phone.getByRole("radio", { name: "301" }).click();
  await phone.getByLabel("Player 1 name").fill("Ann");
  await phone.getByLabel("Player 2 name").fill("Bob");
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("301");
  await typeDarts(phone, ["T20"]);
  await audit(phone, "remote x01");
  await audit(tv, "tv x01");
  await phone.getByRole("radio", { name: "Total" }).click();
  await audit(phone, "remote total");
  await phone.getByRole("radio", { name: "Darts" }).click();
  // Ann's first visit ends on 121 (three T20s); Bob misses; Ann checks out T20 T15 D8.
  await typeDarts(phone, ["T20", "T20"]);
  await phone.getByRole("button", { name: "Next player" }).click();
  for (let i = 0; i < 3; i++) await phone.getByRole("button", { name: "Miss", exact: true }).click();
  await phone.getByRole("button", { name: "Next player" }).click();
  await typeDarts(phone, ["T20", "T15", "D8"]);
  await expect(phone.getByTestId("winner")).toHaveText("Ann wins");
  await audit(phone, "remote game over");
  await expect(tv.getByTestId("winner")).toBeVisible();
  await audit(tv, "tv summary");

  // A practice game: Around the Clock.
  await phone.getByRole("radio", { name: "Practice" }).click();
  await phone.getByRole("radio", { name: "Around the clock" }).click();
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("1");
  await audit(phone, "remote practice");
  await audit(tv, "tv practice");
  // Checkout practice: the finish, the route box and the progress line.
  phone.once("dialog", (d) => void d.accept());
  await phone.getByText("Game options").click();
  await phone.getByRole("button", { name: "End game" }).click();
  await expect(phone.getByRole("button", { name: "Start game" })).toBeVisible();
  await phone.getByRole("radio", { name: "Practice" }).click();
  await phone.getByRole("radio", { name: "Checkouts" }).click();
  await audit(phone, "remote setup checkouts");
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-progress")).toContainText("Finish 1 of 10");
  await audit(phone, "remote checkouts");
  await audit(tv, "tv checkouts");

  await phone.goto(`/r/${code}/stats/QW5u`);
  await expect(phone.getByRole("heading", { name: "Ann" })).toBeVisible();
  await expect(phone.getByTestId("stats-loading")).toHaveCount(0);
  await audit(phone, "stats");
  await phone.goto(`/r/${code}/games`);
  await expect(phone.getByRole("link").filter({ hasText: "Ann" }).first()).toBeVisible();
  await audit(phone, "past games");
  await phone.getByRole("link").filter({ hasText: "Ann won" }).first().click();
  await expect(phone.getByTestId("game-meta")).toBeVisible();
  await audit(phone, "game record");
  await phone.goto(`/r/${code}/camera`);
  await expect(phone.getByRole("heading").first()).toBeVisible();
  await audit(phone, "camera");

  await Promise.all([phoneCtx.close(), tvCtx.close()]);
  console.log(
    `AXE FINDINGS (${findings.length})\n${findings.join("\n")}\nLESSER (${lesser.length})\n${lesser.join("\n")}`,
  );
  expect(findings).toEqual([]);
});

test("the accessibility check catches a known problem", async ({ page }) => {
  // A button with no name and low-contrast text: if this passed, the check above would mean nothing.
  await page.setContent(
    '<main><h1>Test</h1><button></button><p style="color:#777;background:#888">Hard to read</p></main>',
  );
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(result.violations.map((v) => v.id).sort()).toEqual(expect.arrayContaining(["button-name", "color-contrast"]));
});

test("the experimental check catches a name that doesn't match the visible text", async ({ page }) => {
  await page.setContent(
    '<main><h1>Test</h1><button aria-label="Dart 1, next to throw"><b aria-hidden="true">–</b>Dart 1</button><button aria-label="Next to throw">Dart 2</button></main>',
  );
  const result = await new AxeBuilder({ page }).withRules(EXPERIMENTAL).analyze();
  expect(result.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.html}`))).toEqual([
    'label-content-name-mismatch <button aria-label="Next to throw">Dart 2</button>',
  ]);
});
