import { parseSegment, segmentCenter } from "@knurl/rules";
import { expect, test, type Page } from "@playwright/test";

// Records the 501 flow on a TV and a phone for the demo video: RECORD_DIR=<dir> pnpm exec playwright test record
const dir = process.env.RECORD_DIR;
test.skip(!dir, "set RECORD_DIR to record the demo video");

const pause = (page: Page, ms = 450) => page.waitForTimeout(ms);

async function tap(page: Page, segment: string) {
  const board = page.locator("svg.k-board");
  const { x, y } = segmentCenter(parseSegment(segment));
  const p = await board.evaluate(
    (svg, [bx, by]) => {
      const m = (svg as unknown as SVGGraphicsElement).getScreenCTM()!;
      return { x: m.a * bx! + m.c * by! + m.e, y: m.b * bx! + m.d * by! + m.f };
    },
    [x, y],
  );
  await page.mouse.click(p.x, p.y);
  await pause(page);
}

test("record a 501 leg: scoreboard and remote", async ({ browser }) => {
  test.setTimeout(120_000);
  const tvContext = await browser.newContext({
    viewport: { width: 960, height: 540 },
    recordVideo: { dir: `${dir}/tv`, size: { width: 960, height: 540 } },
  });
  const phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    recordVideo: { dir: `${dir}/phone`, size: { width: 390, height: 844 } },
  });
  const tv = await tvContext.newPage();
  const phone = await phoneContext.newPage();
  await phone.goto("about:blank");

  await tv.goto("/");
  await pause(tv, 900);
  await tv.getByRole("button", { name: "Create a room" }).click();
  const code = (await tv.getByTestId("room-code").textContent())!;
  await pause(tv, 900);
  await phone.goto(`/r/${code}`);
  await pause(phone, 700);
  await phone.getByRole("link", { name: /Remote/ }).click();
  await phone.getByLabel("Player 1 name").fill("Ann");
  await phone.getByLabel("Player 2 name").fill("Bob");
  await pause(phone, 600);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toBeVisible();
  await pause(phone, 600);

  const next = async () => {
    await phone.getByRole("button", { name: "Next player" }).click();
    await pause(phone, 700);
  };
  for (const s of ["T20", "T20", "T20"]) await tap(phone, s);
  await next();
  await tap(phone, "S20");
  await tap(phone, "S1");
  // Two-tap correction: the S1 was really an S5.
  await phone.getByRole("group", { name: "This visit", exact: true }).getByRole("button").nth(1).click();
  await pause(phone, 700);
  await tap(phone, "S5");
  // Just after a correction a tap can be the second half of a double tap, and does nothing.
  await pause(phone, 800);
  await tap(phone, "S5");
  await next();
  for (const s of ["T20", "T20", "T20"]) await tap(phone, s);
  await next();
  for (const s of ["S1", "S1", "S1"]) await tap(phone, s);
  await next();
  await tap(phone, "T20");
  await tap(phone, "T19");
  await tap(phone, "D12");
  await expect(tv.getByTestId("winner")).toHaveText("Ann wins");
  await pause(tv, 3000);
  await tvContext.close();
  await phoneContext.close();
});
