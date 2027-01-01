import { expect, test } from "@playwright/test";
import { apiRoom } from "./helpers";

const shotsDir = process.env.SHOTS;

for (const [width, height] of [
  [1920, 1080],
  [1280, 720],
] as const) {
  test(`the TV's new-game form fits a ${width}×${height} screen at TV size`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const tv = await ctx.newPage();
    const code = await apiRoom(tv);
    await tv.goto(`/r/${code}/scoreboard`);
    await tv.getByRole("button", { name: "or set one up here" }).click();
    const start = tv.getByRole("button", { name: "Start game" });
    // Enabled once the room connection is open.
    await expect(start).toBeEnabled();
    await expect(tv.getByTestId("setup-room-code")).toHaveText(code);
    await expect(tv.getByRole("img", { name: /QR code for/ })).toBeVisible();
    const cancel = tv.getByRole("button", { name: "Cancel" });
    const check = async (state: string) => {
      for (const button of [start, cancel]) {
        const box = (await button.boundingBox())!;
        expect(box.y + box.height, `${state}: bottom`).toBeLessThanOrEqual(height);
      }
      // The page itself doesn't scroll, and the type is TV size (30 px labels at 1080p, scaled).
      expect(
        await tv.evaluate(() => document.documentElement.scrollHeight),
        `${state}: page height`,
      ).toBeLessThanOrEqual(height);
      const size = await start.evaluate((b) => parseFloat(getComputedStyle(b).fontSize));
      expect(size, `${state}: Start game text`).toBeGreaterThanOrEqual((30 * height) / 1080);
      // The room's QR code stays on screen, so phones can still join, below the last player without overlap.
      const qr = (await tv.locator(".setup-join .k-qr").boundingBox())!;
      expect(qr.y + qr.height, `${state}: QR bottom`).toBeLessThanOrEqual(height);
      const rows = await tv
        .locator(".setup-players .player-row")
        .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
      expect(qr.y, `${state}: QR below the players`).toBeGreaterThanOrEqual(Math.max(...rows));
      // The code fills its white square (the quiet zone is part of the code), big enough to scan across a room.
      const code = (await tv.locator(".setup-join .k-qr svg").boundingBox())!;
      expect(code.width / qr.width, `${state}: QR fill`).toBeGreaterThan(0.85);
      expect(code.width, `${state}: QR size`).toBeGreaterThanOrEqual((190 * height) / 1080);
      // Every choice on the form (Play, Game, Finish, Start, Finishes…): each label is on one line with
      // room inside its button, and each button sits inside the choice's background.
      const groups = await tv.locator(".setup-form [role=radiogroup]").evaluateAll((els) =>
        els.map((g) => {
          const outer = g.getBoundingClientRect();
          return {
            name:
              g.getAttribute("aria-label") ??
              document.getElementById(g.getAttribute("aria-labelledby") ?? "")?.textContent ??
              "",
            buttons: [...g.querySelectorAll("[role=radio]")].map((b) => {
              const r = document.createRange();
              r.selectNodeContents(b);
              const text = r.getBoundingClientRect();
              const box = b.getBoundingClientRect();
              return {
                label: b.textContent ?? "",
                lines: new Set([...r.getClientRects()].map((l) => Math.round(l.top))).size,
                padding: Math.min(text.left - box.left, box.right - text.right),
                outside: Math.max(outer.left - box.left, box.right - outer.right),
              };
            }),
          };
        }),
      );
      expect(groups.length, `${state}: choices`).toBeGreaterThanOrEqual(2);
      for (const g of groups)
        for (const b of g.buttons) {
          // Some have exactly this much, and the browser rounds.
          expect(b.padding, `${state}: ${g.name} "${b.label}" label padding`).toBeGreaterThanOrEqual(
            (14 * height) / 1080 - 0.1,
          );
          expect(b.lines, `${state}: ${g.name} "${b.label}" on one line`).toBe(1);
          expect(b.outside, `${state}: ${g.name} "${b.label}" inside the choice`).toBeLessThanOrEqual(0.5);
        }
      if (shotsDir) await tv.screenshot({ path: `${shotsDir}/tv-setup-${width}-${state}.png` });
    };
    await check("two-players");
    for (let i = 0; i < 4; i++) await tv.getByRole("button", { name: "Add player" }).click();
    await expect(tv.getByLabel("Player 6 name")).toBeVisible();
    await check("six-players");
    await tv.getByRole("radio", { name: "Practice" }).click();
    await check("practice");
    for (const name of ["Bob's 27", "Weakest doubles", "Around the clock"]) {
      await tv.getByRole("radio", { name }).click();
      await check(name);
    }
    const names = tv.getByRole("radiogroup", { name: "Game" }).getByRole("radio");
    const tops = await names.evaluateAll((all) => all.map((r) => Math.round(r.getBoundingClientRect().top)));
    expect([tops.length, new Set(tops).size], "eight games in two rows").toEqual([8, 2]);
    const legs = tv.getByTestId("legs-value");
    expect((await legs.boundingBox())!.height, "legs on one line").toBeLessThan((60 * height) / 1080);
    await tv.getByRole("radio", { name: "Checkouts" }).click();
    await tv.getByRole("radio", { name: "101–170" }).click();
    await check("checkouts");
    await cancel.click();
    await expect(tv.getByTestId("room-code")).toHaveText(code);
    await ctx.close();
  });
}
