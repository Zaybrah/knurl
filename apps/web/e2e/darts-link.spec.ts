/**
 * The link with which others send pictures of their own board, as the owner sees it on /training, and the page that tells
 * what a phone's camera gives. SHOTS=<folder> saves screenshots.
 */
import { packBoardPicture } from "@knurl/protocol/board-session";
import { TRAINING_CONTENT_TYPE } from "@knurl/protocol/training";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { asOwner, drawnPicture, TRAINING_CODE, TRAINING_URL, trainingServer } from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/darts-${name}.png`, fullPage: true });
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
const AI = "Factory and Anthropic";
const NARROW = { width: 320, height: 568 };
const PC = { width: 1280, height: 900 };

let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer(10, { TRAINING_AI: AI });
});
test.afterEach(() => server.stop());

async function enter(page: Page) {
  await page.goto(`${TRAINING_URL}/training`);
  await page.getByLabel("Private code").fill(TRAINING_CODE);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Evenings" })).toBeVisible();
}
async function owner(browser: Browser) {
  const ctx = await browser.newContext({ viewport: PC, serviceWorkers: "block" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: TRAINING_URL });
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  await enter(page);
  return { page, asked, block: page.getByTestId("darts-link") };
}

/** Somebody who said yes sends a photo of the board and two turns. */
async function session(page: Page, token: string) {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const id = Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex");
  const ask = (path: string, authorization: string, body: object | Uint8Array<ArrayBuffer>) =>
    fetch(`${TRAINING_URL}/api/training/sessions${path}`, {
      method: "POST",
      headers: {
        authorization,
        "content-type": body instanceof Uint8Array ? TRAINING_CONTENT_TYPE : "application/json",
      },
      body: body instanceof Uint8Array ? body : JSON.stringify(body),
    });
  const begun = await ask("", `Link ${token}`, {
    ...{ key, session: id, before: false },
    told: { text: 3, ai: AI },
  });
  expect(begun.status).toBe(201);
  const { deletes } = (await begun.json()) as { deletes: number };
  const board = [
    [240, 60],
    [240, 420],
    [60, 240],
    [420, 240],
  ].map(([x, y]) => ({ x: x!, y: y!, confidence: 0.9 }));
  for (const place of ["photo-1", "turn-1-0", "turn-1-1", "turn-2-1"]) {
    const info = { session: id, place, age: 0, deletes, board: place === "photo-1" ? null : board, tips: [] };
    const packed = packBoardPicture(
      { ...info, from: { width: 1920, height: 1080 }, model: "knurl-darts-0.5.0.onnx", app: "e2e" },
      await drawnPicture(page, place),
    );
    expect((await ask("/pictures", `Bearer ${key}`, packed)).status).toBe(201);
  }
  const phone = {
    ...{ browser: "Chrome", browserVersion: "143", system: "Android", systemVersion: "15", model: "Pixel 8" },
    camera: { backs: 3, nth: 2, gave: { width: 1920, height: 1080 }, most: { width: 3840, height: 2160 } },
  };
  expect((await ask("/times", `Bearer ${key}`, { session: id, throwing: 80, phone })).status).toBe(204);
}

test("the owner makes one link for everybody, sees it again, looks at a session and stops the link", async ({
  browser,
}) => {
  const { page, asked, block } = await owner(browser);
  await expect(block).toContainText("Whoever opens it is asked first");
  await noProblems(page, "no link yet");
  await shot(page, "none-1280");
  await page.setViewportSize(NARROW);
  await noProblems(page, "no link yet on a narrow page");
  await shot(page, "none-320");
  await page.setViewportSize(PC);
  await block.getByLabel("Sessions").selectOption("10");
  await block.getByLabel("Works for").selectOption("3 days");
  await block.getByRole("button", { name: "Make a link" }).click();
  await expect(block).toContainText(/Works until \w{3} \d+ \w+( \d{4})?\. 0 of 10 sessions used\./);
  const copied = async () => {
    await block.getByRole("button", { name: "Copy link" }).click();
    await expect(block.getByText("Link copied.")).toBeVisible();
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const url = await copied();
  expect(url).toMatch(new RegExp(`^${TRAINING_URL}/send-darts#[\\w-]+$`));

  await session(page, url.split("#")[1]!);
  await enter(page);
  // The same link: he can share it once more.
  expect(await copied()).toBe(url);
  await expect(block).toContainText("1 of 10 sessions used.");
  await expect(block).toContainText("1 busy");
  await noProblems(page, "a link");
  await shot(page, "link-1280");
  await page.setViewportSize(NARROW);
  await noProblems(page, "a link on a narrow page");
  await shot(page, "link-320");
  await page.setViewportSize(PC);

  await page.getByRole("radio", { name: /^Visitors/ }).check({ force: true });
  const row = page.getByTestId("training-evening");
  await expect(row).toContainText("Board session, ");
  await expect(row).toContainText("1 photo · 2 turns · ");
  await expect(row).toContainText(`AI may see it once you choose what it's for: ${AI}`);
  await expect(row).toContainText(
    "Pixel 8 · Android 15 · Chrome 143 · camera 2 of 3 · 1080 x 1920, can give 2160 x 3840",
  );
  await shot(page, "session-1280");
  await page.setViewportSize(NARROW);
  await noProblems(page, "a session on a narrow page");
  await shot(page, "session-320");
  await page.setViewportSize(PC);
  await row.getByRole("button", { name: /^Look/ }).click();
  await expect(page.getByRole("heading", { name: /^Board session, / })).toBeVisible();
  await expect(page.locator("[data-picture] img")).toHaveCount(4);
  await expect(page.getByRole("heading", { level: 2 }).first()).toContainText("Board not found by the camera (1)");
  await shot(page, "session-pictures-1280");
  await page.locator("[data-picture]").nth(2).click();
  await expect(page.getByText(/ · Turn 1, picture 1 · \d\d:\d\d/)).toBeVisible();
  await page.getByRole("button", { name: "Back to pictures" }).click();
  await page.getByRole("radio", { name: /^For training/ }).click();
  await expect(page.getByTestId("training-said")).toHaveText("Saved.");
  await page.getByRole("button", { name: "All evenings" }).click();
  await expect(row).toContainText(`AI may see it: ${AI}`);

  const question = (yes: boolean) =>
    new Promise<string>((resolve) =>
      page.once("dialog", (d) => {
        resolve(d.message());
        void (yes ? d.accept() : d.dismiss());
      }),
    );
  const stop = block.getByRole("button", { name: "Stop this link" });
  const no = question(false);
  await stop.click();
  expect(await no).toBe(
    "Stop this link? Nobody can send anything with it any more, also not who is busy now. What was sent stays.",
  );
  await expect(stop).toBeVisible();
  const yes = question(true);
  await stop.click();
  await yes;
  await expect(page.getByTestId("training-said")).toHaveText("The link doesn't work any more.");
  await expect(block.getByRole("button", { name: "Make a link" })).toBeVisible();
  const all = (await (await asOwner("GET")).json()) as { dartsLink: unknown; visitors: { evenings: unknown[] } };
  expect([all.dartsLink, all.visitors.evenings.length]).toEqual([null, 1]);
  // A server around this one can keep the address of every request.
  expect(asked.filter((a) => a.includes(url.split("#")[1]!))).toEqual([]);
});

test("says when all sessions are used, and when more are chosen than fit", async ({ browser }) => {
  await asOwner("POST", "/darts-link", { sessions: 1, until: Date.now() + 3 * 24 * 3_600_000 });
  const { token } = ((await (await asOwner("GET")).json()) as { dartsLink: { token: string } }).dartsLink;
  const { page, block } = await owner(browser);
  await session(page, token);
  await enter(page);
  await expect(block).toContainText(
    "1 of 1 sessions used. Nobody else can begin. Somebody can still be busy, and stopping this link stops them too.",
  );
  await expect(block.getByRole("img")).toHaveCount(0);
  await expect(block.getByRole("button")).toHaveText(["Stop this link"]);
  await noProblems(page, "a link that is used up");
  await shot(page, "used-up-1280");
  page.once("dialog", (d) => void d.accept());
  await block.getByRole("button", { name: "Stop this link" }).click();
  await block.getByLabel("Sessions").selectOption("100");
  await expect(block).toContainText(/This server has room for about \d+ sessions now\. When it's full/);
  await page.setViewportSize(NARROW);
  await noProblems(page, "more than fits on a narrow page");
  await shot(page, "too-many-320");
  await block.getByLabel("Sessions").selectOption("10");
  await expect(block).not.toContainText("has room for");
});

/** A camera with small print before it, that gives 4K when it's asked to, or refuses. */
async function cameraTest(browser: Browser, gives4K: boolean) {
  const ctx = await browser.newContext({ viewport: NARROW, permissions: ["camera"], serviceWorkers: "block" });
  await ctx.addInitScript((can) => {
    const canvas = document.createElement("canvas");
    const c = canvas.getContext("2d")!;
    const print = document.createElement("canvas");
    /** The same print, with as much of it as so many pixels can show. */
    const size = (width: number, height: number) => {
      [canvas.width, canvas.height] = [print.width, print.height] = [width, height];
      const p = print.getContext("2d")!;
      p.fillStyle = "#ddd";
      p.fillRect(0, 0, width, height);
      p.scale(width / 3840, width / 3840);
      p.fillStyle = "#222";
      p.font = "9px sans-serif";
      for (let y = 0; y < 2160; y += 9) p.fillText("darts in the wall ".repeat(60), (y * 7) % 40, y);
    };
    size(1920, 1080);
    const draw = () => {
      c.drawImage(print, 0, 0);
      // Never the same picture twice.
      c.fillStyle = `rgb(${Math.floor(Math.random() * 255)} 0 0)`;
      c.fillRect(0, 0, 20, 20);
    };
    draw();
    setInterval(draw, 50);
    navigator.mediaDevices.getUserMedia = () => {
      const stream = canvas.captureStream(20);
      const [track] = stream.getVideoTracks();
      track!.applyConstraints = () => {
        if (!can) return Promise.reject(new DOMException("no", "OverconstrainedError"));
        size(3840, 2160);
        draw();
        return Promise.resolve();
      };
      return Promise.resolve(stream);
    };
  }, gives4K);
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.goto(`${TRAINING_URL}/camera-test`);
  // Nothing of what it finds, before it looked.
  await expect(page.getByRole("button", { name: "Open the camera" })).toBeVisible();
  await expect(page.getByText("Test again")).toBeHidden();
  await page.getByRole("button", { name: "Open the camera" }).click();
  await expect(page.getByText("Aim at something with small print")).toBeVisible();
  asked.length = 0;
  await page.getByRole("button", { name: "Test it" }).click();
  const found = page.getByRole("region", { name: "What it found" });
  await expect(found.getByText("Nothing was sent.")).toBeVisible({ timeout: 20_000 });
  return { page, found, asked };
}

test("the camera test says whether a page gets a sharper picture, and sends nothing", async ({ browser }) => {
  const { page, found, asked } = await cameraTest(browser, true);
  await expect(found).toContainText("This phone gives a page 4K, and it's sharper.");
  await expect(found).toContainText("Usual picture: 1920 x 1080. Largest: 3840 x 2160.");
  await expect(found.getByRole("img")).toHaveCount(2);
  await noProblems(page, "the camera test");
  await shot(page, "camera-test-320");
  const photo = await drawnPicture(page, "a photo", 1200);
  await page
    .getByLabel("Take a photo")
    .setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(photo) });
  await expect(page.getByText("A photo with the phone's own camera is 1200 x 1200.")).toBeVisible();
  expect(asked.filter((url) => url.startsWith("http"))).toEqual([]);
  await page.getByRole("button", { name: "Test again" }).click();
  await expect(page.getByRole("button", { name: "Open the camera" })).toBeVisible();
});

test("the camera test says so when the phone refuses 4K", async ({ browser }) => {
  const { page, found } = await cameraTest(browser, false);
  await expect(found).toContainText("This phone doesn't give a page more than 1920 x 1080.");
  await expect(found.getByRole("img")).toHaveCount(0);
  await shot(page, "camera-test-refused-320");
});
