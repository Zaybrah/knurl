import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";

/** Elements of the TV's stage that reach past the bar's right edge (the screen's padding). */
const pastTheEdge = (tv: Page) =>
  tv.evaluate(() => {
    const edge = document.querySelector(".tv-bar")!.getBoundingClientRect().right;
    return [...document.querySelectorAll(".tv-stage *")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > edge + 0.5;
      })
      .map(
        (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${(el.textContent ?? "").slice(0, 20)}"`,
      );
  });

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
  [1024, 576],
] as const) {
  test(`X01 on a ${width}×${height} TV: a long name and a three-dart route stay inside the bar's edge`, async ({
    browser,
  }) => {
    const tvCtx = await browser.newContext({ viewport: { width, height } });
    const tv = await tvCtx.newPage();
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const phone = await phoneCtx.newPage();
    await phone.goto(`/r/${code}/remote`);
    await expectOpen(phone);
    // Three players, the first with a 24-character name: the rail shows the other two.
    await phone.getByRole("button", { name: "Add player" }).click();
    await phone.getByLabel("Player 1 name").fill("Maximiliaan van der Berg");
    await phone.getByRole("button", { name: "Start game" }).click();
    await expect(tv.getByTestId("score-0")).toHaveText("501");
    expect(await pastTheEdge(tv), "at the start").toEqual([]);
    // 180 twice, the others missing: 141 left, a three-dart route (T20 T19 D12).
    await phone.getByText("Type a dart").click();
    for (let round = 0; round < 2; round++) {
      for (const d of ["T20", "T20", "T20"]) {
        await phone.getByLabel("Type a dart").fill(d);
        await phone.getByRole("button", { name: "Enter" }).click();
      }
      for (let p = 0; p < 2; p++) {
        await phone.getByRole("button", { name: "Next player" }).click();
        for (let i = 0; i < 3; i++) await phone.getByRole("button", { name: "Miss", exact: true }).click();
      }
      await phone.getByRole("button", { name: "Next player" }).click();
    }
    await expect(tv.getByTestId("score-0")).toHaveText("141");
    await expect(tv.getByText("T20 T19 D12")).toBeVisible();
    expect(await pastTheEdge(tv), "with a three-dart route").toEqual([]);
    if (process.env.SHOTS) await tv.screenshot({ path: `${process.env.SHOTS}/tv-x01-route-${width}.png` });
    expect(await tv.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    // The slots keep their width through the visit as the route gets shorter.
    const slotsWidth = () =>
      tv.locator(".tv-foot .k-slots").evaluate((el) => Math.round(el.getBoundingClientRect().width));
    const widths = [await slotsWidth()];
    for (const d of ["T20", "T19"]) {
      await phone.getByLabel("Type a dart").fill(d);
      await phone.getByRole("button", { name: "Enter" }).click();
      await expect(tv.getByTestId("checkout")).toHaveText(d === "T20" ? "T19 D12" : "D12");
      widths.push(await slotsWidth());
    }
    expect(new Set(widths).size, `slot widths through the visit: ${widths.join(", ")}`).toBe(1);
    // Each slot keeps at least 160 units.
    const slot = await tv
      .locator(".tv-foot .k-slot")
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(slot).toBeGreaterThanOrEqual((160 * height) / 1080 - 0.5);
    // The rail's scores are fully on screen.
    for (const i of [1, 2]) {
      const box = (await tv.getByTestId(`score-${i}`).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await Promise.all([tvCtx.close(), phoneCtx.close()]);
  });
}
