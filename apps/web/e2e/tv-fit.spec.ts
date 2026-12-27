import { expect, test, type Page } from "@playwright/test";
import { apiRoom, expectOpen } from "./helpers";
import { room } from "./tv-room";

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

test("the legs in a match are as big as the rest of the TV, and stay on it", async ({ page: tv }) => {
  const { start } = await room(tv);
  const players = ["Bartholomeus van den Ber", "Maximiliaan van der Berg", "Theodora van Oosterwijk"];
  for (const [config, circles] of [
    [{ kind: "x01", players, startScore: 501, legs: 5 }, 15],
    // As a number, for everyone alike: the circles don't fit beside a long name in the rail.
    [{ kind: "x01", players, startScore: 501, legs: 6 }, 0],
    [{ kind: "cricket", players: players.slice(0, 2), legs: 5 }, 10],
    [{ kind: "cricket", players: players.slice(0, 2), legs: 11 }, 0],
    [{ kind: "cricket", players, legs: 11 }, 0],
    [{ kind: "cricket", players, legs: 5 }, 15],
  ] as const) {
    await start(config);
    const legs = tv.getByRole("img", { name: `0 of ${config.legs} legs`, exact: true });
    await expect(legs).toHaveCount(config.players.length);
    if (circles === 0) {
      const ink = await tv
        .locator(".tv-bar strong")
        .first()
        .evaluate((e) => getComputedStyle(e).color);
      for (const one of await legs.all()) {
        await expect(one).toHaveText(`0/${config.legs}`);
        await expect(one).toHaveCSS("color", ink);
      }
    }
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [1024, 576],
    ] as const) {
      await tv.setViewportSize({ width, height });
      const at = `${config.kind}, first to ${config.legs} at ${width}`;
      const sizes = await tv
        .locator(".k-legs i")
        .evaluateAll((all) => all.map((e) => Math.round((e.getBoundingClientRect().width * 1920) / innerWidth)));
      expect.soft(sizes, at).toEqual(Array.from({ length: circles }, () => 24));
      const edge = (await tv.locator(".tv-bar").boundingBox())!;
      for (const box of await legs.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().right)))
        expect.soft(box, at).toBeLessThanOrEqual(edge.x + edge.width + 0.5);
    }
  }
});

test("everyone's legs stand first on the second line of the compact rows, and the scores stay in place", async ({
  page: tv,
}) => {
  test.slow();
  const { start, hand } = await room(tv);
  // One word can't go to a second line: it is as wide as a name can be.
  const names = ["Bartholomeus van den Ber", "W".repeat(24), "Theodora van Oosterwijk"];
  const players = [...names, "Wilhelmina van der Veer", "Alexander van den Bosch", "Christoffel van Dijk"];
  const rows = tv.locator(".tv-compact");
  for (const [kind, n] of [
    ["x01", 4],
    ["x01", 6],
    ["clock", 2],
    ["clock", 6],
  ] as const) {
    const scores = () =>
      rows.locator(".k-score").evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().right)));
    const config = { kind, players: players.slice(0, n), ...(kind === "x01" && { startScore: 141 }) };
    await start(config);
    await expect(rows).toHaveCount(n - 1);
    const [before, height] = [await scores(), (await rows.first().boundingBox())!.height];
    for (const legs of [3, 4, 11]) {
      await start({ ...config, legs });
      const all = tv.getByRole("img", { name: `0 of ${legs} legs`, exact: true });
      await expect(all).toHaveCount(n);
      await expect(tv.locator(".k-legs")).toHaveCount(legs === 3 ? n : 0);
      for (const [width, height] of [
        [1920, 1080],
        [1280, 720],
        [1024, 576],
      ] as const) {
        await tv.setViewportSize({ width, height });
        const found = await rows.evaluateAll((all) => {
          const edge = document.querySelector(".tv-bar")!.getBoundingClientRect().right;
          return all.map((row) => {
            const [name, line, score] = [".tv-compact__name", ".tv-meta", ".k-score"].map((q) => row.querySelector(q)!);
            const [mine, text] = [...line!.children].map((e) => e.getBoundingClientRect());
            const u = innerWidth / 1920;
            return {
              isFirst: Math.abs(mine!.left - name!.getBoundingClientRect().left) < 1,
              isApart: Math.abs(text!.left - mine!.right - 24 * u) < 1,
              isInside: score!.getBoundingClientRect().right <= edge + 0.5,
              fits:
                text!.right <= score!.getBoundingClientRect().left && row.getBoundingClientRect().bottom <= innerHeight,
              lines: Math.round(text!.height / (45 * u)),
            };
          });
        });
        const at = `${kind}, ${n} players, first to ${legs} at ${width}`;
        expect
          .soft(found, at)
          .toEqual(found.map(() => ({ isFirst: true, isApart: true, isInside: true, fits: true, lines: 1 })));
      }
      await tv.setViewportSize({ width: 1280, height: 720 });
      expect.soft([await scores(), (await rows.first().boundingBox())!.height]).toEqual([before, height]);
      await tv.waitForTimeout(400);
    }
  }
  // Each player their own.
  await start({ kind: "x01", players, startScore: 2, legs: 3 });
  for (const m of [{ type: "throw", dart: { segment: "D1" } }, { type: "takeout" }, { type: "takeout" }]) await hand(m);
  await expect(rows.filter({ hasText: players[0]! }).locator(".k-legs")).toHaveAccessibleName("1 of 3 legs");
  await expect(rows.locator(".is-won")).toHaveCount(1);
});

test("Cricket with two players: both sides stay level, and only a name is cut short", async ({ page: tv }) => {
  const { start } = await room(tv);
  const [long, wide] = ["Bartholomeus van den Ber", "W".repeat(24)];
  for (const [players, legs] of [
    [[long, "Bob"], 1],
    [[long, "Maximiliaan van der Berg"], 3],
    [["Ann", wide], 3],
    [[long, "Bob"], 5],
    [[wide, "Theodora van Oosterwijk"], 5],
  ] as const) {
    await start({ kind: "cricket", players, legs });
    await expect(tv.locator(".tv-cricket__side").last()).toContainText(players[1]);
    await expect(tv.locator(".tv-cricket__side .k-legs i")).toHaveCount(legs === 1 ? 0 : 2 * legs);
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [1024, 576],
    ] as const) {
      await tv.setViewportSize({ width, height });
      const found = await tv.evaluate(() => {
        const box = (e: Element) => e.getBoundingClientRect();
        const sides = [...document.querySelectorAll(".tv-cricket__side")];
        const points = [0, 1].map((i) => Math.round(box(document.querySelector(`[data-testid=score-${i}]`)!).top));
        const inside = sides.every((side) =>
          [...side.querySelectorAll(".row > *, .row i")].every(
            (e) => box(e).left >= box(side).left - 0.5 && box(e).right <= box(side).right + 0.5,
          ),
        );
        return { isLevel: points[0] === points[1], inside };
      });
      expect
        .soft(found, `${players.join(" and ")}, first to ${legs} at ${width}`)
        .toEqual({ isLevel: true, inside: true });
    }
  }
});

test("Cricket: the marks stand below every dart, however short it is", async ({ page: tv }) => {
  const { start } = await room(tv);
  for (const players of [
    ["Ann", "Bob"],
    ["Ann", "Bob", "Cas"],
  ]) {
    await start({ kind: "cricket", players }, "S5", "S20", "T17");
    const slots = tv.locator(".k-slot");
    await expect(slots).toHaveText(["S5 0 marks", "S20 1 mark", "T17 3 marks"]);
    const below = await slots.evaluateAll((all) =>
      all.map((slot) => {
        const text = document.createRange();
        text.selectNode(slot.lastChild!);
        const [dart, marks] = [slot.querySelector("b")!.getBoundingClientRect(), text.getBoundingClientRect()];
        const place = slot.getBoundingClientRect();
        return marks.top >= dart.bottom - 1 && Math.abs(marks.left - dart.left) < 1 && marks.bottom <= place.bottom;
      }),
    );
    expect(below).toEqual([true, true, true]);
    if (process.env.SHOTS) await tv.screenshot({ path: `${process.env.SHOTS}/cricket-slots-${players.length}.png` });
  }
});

test("Cricket: every row, mark and score is on the TV, with 1 to 6 players", async ({ page: tv }) => {
  test.slow();
  const { start, ask, hand } = await room(tv);
  const names = [
    "Bartholomeus van den Ber",
    "Maximiliaan van der Berg",
    "Theodora van Oosterwijk",
    "Bob",
    "Cas",
    "Dee",
  ];
  /** What isn't wholly on the screen, or is cut short. Only a name may be. */
  const problems = () =>
    tv.evaluate(() => {
      const stage = document.querySelector('[aria-label^="Cricket"]')!;
      const edge = document.querySelector(".tv-bar")!.getBoundingClientRect();
      // As wide as the margin at the sides is on a TV: some cut off the outer edge.
      const bottom = innerHeight - innerWidth * 0.0375 * (9 / 16);
      const inside = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.left >= edge.left - 0.5 && r.right <= edge.right + 0.5 && r.top >= edge.bottom && r.bottom <= bottom;
      };
      const all = {
        marks: [...stage.querySelectorAll("[data-testid^=marks-]")],
        numbers: [...stage.querySelectorAll(".tv-cricket__num, tbody td:first-child")],
        scores: [...document.querySelectorAll("[data-testid^=score-]")],
        darts: [...document.querySelectorAll(".tv .k-slot")],
        state: [...document.querySelectorAll(".tv-state, .tv-label .brass")],
      };
      const bad = Object.entries(all).flatMap(([what, es]) =>
        es
          .filter((e) => !inside(e) || e.scrollWidth > e.clientWidth + 1)
          .map((e) => `${what}: ${e.getAttribute("data-testid") ?? e.textContent}`),
      );
      return { bad, counts: [all.marks.length, all.numbers.length, all.scores.length, all.darts.length] };
    });
  for (let n = 1; n <= names.length; n++) {
    await start({ kind: "cricket", players: names.slice(0, n) }, "T20", "SB", "S5");
    for (const asks of [false, true]) {
      if (asks) {
        await ask();
        await expect(tv.getByText("Darts out? Press it on the phone")).toBeVisible();
      }
      for (const [width, height] of [
        [1920, 1080],
        [1280, 720],
        [1024, 576],
        [1024, 768],
      ] as const) {
        await tv.setViewportSize({ width, height });
        const at = `${n} players at ${width}×${height}${asks ? ", asking" : ""}`;
        expect.soft(await problems(), at).toEqual({ bad: [], counts: [7 * n, 7, n, 3] });
        if (n === 2) continue;
        // Equal columns, and marks that aren't far from their numbers.
        const widths = await tv
          .locator(".tv-table thead th:not(:first-child)")
          .evaluateAll((all) => all.map((e) => (e.getBoundingClientRect().width * 1920) / innerWidth));
        const width480 = Math.min(480, (1776 - 160) / n);
        for (const w of widths) expect.soft(Math.abs(w - width480), `${at}: ${widths.join(", ")}`).toBeLessThan(1.5);
      }
    }
  }

  // In a match: the legs beside each name, and everything else as big as before.
  const sizes = () =>
    tv
      .locator(".tv-table tr, .tv-table .k-score")
      .evaluateAll((all) => all.map((e) => Math.round((e.getBoundingClientRect().height * 1080) / innerHeight)));
  await tv.setViewportSize({ width: 1280, height: 720 });
  for (const n of [1, 3, 4, 5, 6]) {
    const players = names.slice(0, n);
    await start({ kind: "cricket", players });
    await expect(tv.getByTestId(`score-${n - 1}`)).toBeVisible();
    await expect(tv.locator(".tv-table [aria-label$=legs]")).toHaveCount(0);
    const before = await sizes();
    for (const legs of [3, 5, 11]) {
      // The server takes ten messages a second from one device.
      await tv.waitForTimeout(400);
      await start({ kind: "cricket", players, legs });
      const each = tv.locator(".tv-table").getByRole("img", { name: `0 of ${legs} legs`, exact: true });
      await expect(each).toHaveCount(n);
      const at = `${n} players, first to ${legs}`;
      expect.soft(await problems(), at).toEqual({ bad: [], counts: [7 * n, 7, n, 3] });
      expect.soft(await sizes(), at).toEqual(before);
      const heads = await tv.locator(".tv-cricket-all__head").evaluateAll((all) =>
        all.map((head) => {
          const [name, won] = [...head.children].map((e) => e.getBoundingClientRect());
          const [cell, unit] = [head.closest("th")!.getBoundingClientRect(), innerWidth / 1920];
          const isWhole = won!.left >= cell.left && won!.right <= name!.left;
          return [isWhole, name!.width >= 99 * unit || head.children[0]!.scrollWidth <= name!.width + 1];
        }),
      );
      expect.soft(heads, at).toEqual(players.map(() => [true, true]));
    }
  }
  await expect(tv.locator(".tv-table .k-legs")).toHaveCount(0);
  await tv.waitForTimeout(3000);
  await start({ kind: "cricket", players: ["Ann", "Bob", "Cas"], legs: 3 });
  for (const visit of [
    ["T20", "T19", "T18"],
    ["T17", "T16", "T15"],
    ["DB", "SB"],
  ]) {
    await tv.waitForTimeout(1500);
    for (const segment of visit) await hand({ type: "throw", dart: { segment } });
    await hand({ type: "takeout" });
    if (visit.length === 3)
      for (const type of ["throw", "takeout", "throw", "takeout"])
        await hand({ type, ...(type === "throw" && { dart: { segment: "MISS" } }) });
  }
  await expect(tv.locator(".tv-table .k-legs").first()).toHaveAccessibleName("1 of 3 legs");
  await expect(tv.locator(".tv-table .k-legs .is-won")).toHaveCount(1);

  // The darts stay in place, whatever stands before them.
  await start({ kind: "cricket", players: ["Ann", "Bob", "Cas"] });
  const slots = tv.locator(".tv-head .k-slots");
  const texts = ["Dart 1 of 3", "Take the darts out", "Darts out? Press it on the phone"];
  const at = [];
  for (const [i, text] of texts.entries()) {
    if (i === 1) for (const segment of ["T20", "SB", "S5"]) await hand({ type: "throw", dart: { segment } });
    if (i === 2) await ask();
    await expect(tv.locator(".tv-state")).toHaveText(text);
    at.push(await slots.evaluate((e) => Math.round(e.getBoundingClientRect().left)));
  }
  expect(at).toEqual([at[0], at[0], at[0]]);
});
