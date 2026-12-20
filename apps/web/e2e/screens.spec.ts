import { playerId } from "@knurl/protocol";
import { parseSegment, segmentCenter } from "@knurl/rules";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Screenshots of every screen for design review: SHOTS=<dir> pnpm exec playwright test screens
const dir = process.env.SHOTS;
test.skip(!dir, "set SHOTS to a directory to capture screenshots");

const TV = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };
const shot = (page: Page, name: string) => page.screenshot({ path: `${dir}/after-${name}.png` });

async function tap(page: Page, segment: string) {
  if (segment === "MISS") return page.getByRole("button", { name: "Miss", exact: true }).click();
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
}

async function room(browser: Browser) {
  const tv = await (await browser.newContext({ viewport: TV })).newPage();
  await tv.goto("/");
  await tv.getByRole("button", { name: "Create a room" }).click();
  const code = (await tv.getByTestId("room-code").textContent())!;
  const phone = await (await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 })).newPage();
  return { tv, phone, code };
}

test("landing, join and role screens", async ({ browser }) => {
  const desktop = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await desktop.goto("/");
  await shot(desktop, "landing-desktop");
  const phone = await (await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 })).newPage();
  await phone.goto("/");
  await phone.screenshot({ path: `${dir}/after-landing-phone.png`, fullPage: true });
  await phone.goto("/join");
  await phone.getByLabel("Room code").fill("KX7P");
  await shot(phone, "join");
  await phone.getByRole("button", { name: "Join room" }).click();
  await expect(phone.getByRole("alert")).toBeVisible();
  await shot(phone, "join-error");
  await phone.goto("/r/KX7PQR");
  await shot(phone, "role");
});

test("X01 on the TV and the remote", async ({ browser }) => {
  const { tv, phone, code } = await room(browser);
  let offline = false;
  const sockets: { close: (o: { code: number }) => Promise<void> }[] = [];
  await phone.routeWebSocket(/\/ws$/, (ws) => {
    if (offline) return void ws.close({ code: 1001 });
    ws.connectToServer();
    sockets.push(ws);
  });
  await shot(tv, "tv-lobby-empty");
  await phone.goto(`/r/${code}/remote`);
  await expect(tv.getByText("Remote", { exact: true }).first()).toBeVisible();
  await shot(tv, "tv-lobby");
  await phone.getByLabel("Player 1 name").fill("Gerrit");
  await phone.getByLabel("Player 2 name").fill("Sanne");
  await shot(phone, "new-game");
  await phone.getByRole("button", { name: "Start game" }).click();
  const visit = async (darts: string[]) => {
    for (const s of darts) await tap(phone, s);
    await phone.getByRole("button", { name: "Next player" }).click();
  };
  await visit(["T20", "T20", "T20"]);
  await visit(["T20", "S20", "S5"]);
  await visit(["T20", "T20", "T20"]);
  await visit(["S1", "S1", "S1"]);
  await tap(phone, "T20");
  await expect(tv.getByTestId("checkout")).toBeVisible();
  await shot(tv, "tv-x01");
  await shot(phone, "remote");
  const firstSlot = phone.getByRole("group", { name: "This visit", exact: true }).getByRole("button").first();
  await firstSlot.click();
  await shot(phone, "remote-correct");
  await firstSlot.click();
  await phone.getByRole("button", { name: "Undo" }).click();
  await expect(phone.getByRole("status").filter({ hasText: "Removed" })).toBeVisible();
  await shot(phone, "remote-undo");
  // Cut the connection and refuse reconnects until released, as when a phone loses Wi-Fi.
  offline = true;
  sockets.forEach((s) => void s.close({ code: 1001 }));
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  await shot(phone, "remote-offline");
  offline = false;
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "open", { timeout: 20_000 });
  for (const s of ["T20", "T19", "D12"]) await tap(phone, s);
  await expect(tv.getByTestId("winner")).toBeVisible();
  await shot(tv, "tv-won");
  await shot(phone, "remote-won");
  await phone.goto(`/r/${code}/stats/${playerId("Gerrit")}`);
  await expect(phone.getByText("3-dart average")).toBeVisible();
  await phone.screenshot({ path: `${dir}/after-stats.png`, fullPage: true });
  await phone.goto(`/r/${code}/stats/${playerId("Nobody")}`);
  await expect(phone.getByTestId("stats-empty")).toBeVisible();
  await shot(phone, "stats-empty");
});

test("Cricket on the TV, and the camera role", async ({ browser }) => {
  const { tv, phone, code } = await room(browser);
  await phone.goto(`/r/${code}/remote`);
  await phone.getByRole("radio", { name: "Cricket" }).click();
  await phone.getByLabel("Player 1 name").fill("Gerrit");
  await phone.getByLabel("Player 2 name").fill("Sanne");
  await phone.getByRole("button", { name: "Start game" }).click();
  for (const s of ["T20", "T19", "T18"]) await tap(phone, s);
  await phone.getByRole("button", { name: "Next player" }).click();
  for (const s of ["T20", "S19", "D17"]) await tap(phone, s);
  await phone.getByRole("button", { name: "Next player" }).click();
  for (const s of ["S17", "T19"]) await tap(phone, s);
  await shot(tv, "tv-cricket");
  await shot(phone, "remote-cricket");
  const cam = await (await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 })).newPage();
  await cam.goto(`/r/${code}/camera`);
  await expect(cam.getByTestId("detector-status")).toHaveText("Ready");
  await shot(cam, "camera");
});

test("match play: legs dots, leg won and match over", async ({ browser }) => {
  const { tv, phone, code } = await room(browser);
  await phone.goto(`/r/${code}/remote`);
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "open");
  await phone.getByRole("radio", { name: "301" }).click();
  await phone.getByRole("button", { name: "More legs" }).click();
  await phone.getByLabel("Player 1 name").fill("Gerrit");
  await phone.getByLabel("Player 2 name").fill("Sanne");
  await shot(phone, "new-game-legs");
  await phone.getByRole("button", { name: "Start game" }).click();
  const visit = async (darts: string[], end = true) => {
    for (const s of darts) await tap(phone, s);
    if (end) await phone.getByRole("button", { name: "Next player" }).click();
  };
  await visit(["T20", "T20", "T20"]);
  await visit(["T20", "S20", "S5"]);
  await visit(["T20", "T11", "D14"], false);
  await expect(tv.getByTestId("leg-winner")).toBeVisible();
  await shot(tv, "tv-leg-won");
  await shot(phone, "remote-leg-won");
  await phone.getByRole("button", { name: "Next leg" }).click();
  await visit(["T20", "S20", "S1"]);
  await expect(tv.getByTestId("leg")).toHaveText(" · Leg 2");
  await shot(tv, "tv-x01-legs");
  await visit(["T20", "T20", "T20"]);
  await visit(["S1", "S1", "S1"]);
  await visit(["T20", "T11", "D14"], false);
  await expect(tv.getByTestId("winner")).toBeVisible();
  await shot(tv, "tv-match-won");
});

test("three players on a 1080p TV, with legs", async ({ browser }) => {
  const tv = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  await tv.goto("/");
  await tv.getByRole("button", { name: "Create a room" }).click();
  const code = (await tv.getByTestId("room-code").textContent())!;
  const phone = await (await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 })).newPage();
  await phone.goto(`/r/${code}/remote`);
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "open");
  await phone.getByRole("radio", { name: "301" }).click();
  await phone.getByRole("button", { name: "More legs" }).click();
  await phone.getByRole("button", { name: "Add player" }).click();
  await phone.getByLabel("Player 1 name").fill("Gerrit");
  await phone.getByLabel("Player 2 name").fill("Sanne");
  await phone.getByLabel("Player 3 name").fill("Maximiliaan");
  await phone.getByRole("button", { name: "Start game" }).click();
  const visit = async (darts: string[], end = true) => {
    for (const s of darts) await tap(phone, s);
    if (end) await phone.getByRole("button", { name: "Next player" }).click();
  };
  await visit(["T20", "T20", "T20"]);
  await visit(["T20", "S20", "S5"]);
  await visit(["S20", "S20", "S20"]);
  await tap(phone, "T20");
  await expect(tv.getByTestId("checkout")).toBeVisible();
  await shot(tv, "tv-x01-3p-1080");
  await visit(["T11", "D14"], false);
  await expect(tv.getByTestId("leg-winner")).toBeVisible();
  await shot(tv, "tv-leg-won-3p-1080");
});
