/**
 * /computer-test: a phone sends stills straight to a computer, which looks at them with a stand-in model. Two pages of one
 * browser, so this says nothing about the speed of a real network. SHOTS=<folder> saves screenshots.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/computer-test-${name}.png`, fullPage: true });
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
/** How many messages the phone sent over the straight connection. */
const sentStraight = (phone: Page) => phone.evaluate(() => (window as unknown as { straight: number }).straight);

/** The computer with its code, and the phone that scanned it. `before`: something in the phone before its page. */
async function start(
  browser: Browser,
  {
    before = () => undefined,
    otherKey = false,
    pcs = browser,
    beforePc = null as ((ctx: BrowserContext) => Promise<unknown>) | null,
  } = {},
) {
  const ctx = await browser.newContext({ permissions: ["camera"], serviceWorkers: "block" });
  /** A browser of its own, so that it can stop without the phone. */
  const pc =
    pcs === browser
      ? ctx
      : await pcs.newContext({ serviceWorkers: "block", baseURL: test.info().project.use.baseURL! });
  await pc.route("**/models/*.onnx", (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body: Buffer.from(fakeModel()) }),
  );
  await beforePc?.(pc);
  const computer = await pc.newPage();
  await computer.setViewportSize({ width: 1280, height: 800 });
  await computer.goto("/computer-test");
  await computer.getByRole("button", { name: "Start on this computer" }).click();
  const code = computer.getByRole("img", { name: "QR code for the phone" });
  await expect(computer.getByText("Ready. Scan the code with the phone.")).toBeVisible({ timeout: 30_000 });
  await expect(code).toBeVisible();
  const place = new URL(computer.url()).hash.replace("#pc.", "");
  expect(place).toMatch(/^[A-Z0-9]+\.[a-f0-9]{16}$/);

  const phone = await ctx.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.addInitScript(() => {
    Object.assign(window, { straight: 0, cameras: 0 });
    const page = window as unknown as { straight: number; cameras: number };
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const send = RTCDataChannel.prototype.send as (this: RTCDataChannel, data: string) => void;
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: unknown) {
      page.straight++;
      send.call(this, data as string);
    };
    const canvas = Object.assign(document.createElement("canvas"), { width: 1920, height: 1080 });
    const c = canvas.getContext("2d")!;
    setInterval(() => {
      c.fillStyle = "#5b4a3a";
      c.fillRect(0, 0, 1920, 1080);
      for (const [r, colour] of [
        [500, "#111"],
        [407, "#2a8a52"],
        [383, "#e8dcc0"],
        [20, "#b33"],
      ] as const) {
        c.beginPath();
        c.arc(960, 540, r, 0, 7);
        c.fillStyle = colour;
        c.fill();
      }
      c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
      c.fillRect(500, 60, 40, 40);
    }, 50);
    navigator.mediaDevices.getUserMedia = () => {
      page.cameras++;
      return Promise.resolve(canvas.captureStream(20));
    };
  });
  await phone.addInitScript(before);
  /** What goes to the server: no picture fits in it. */
  const toServer: number[] = [];
  const posts: string[] = [];
  phone.on("websocket", (ws) => ws.on("framesent", ({ payload }) => toServer.push(payload.length)));
  phone.on("request", (r) => void (r.method() === "GET" ? undefined : posts.push(r.url())));
  await phone.goto(`/computer-test#${otherKey ? place.replace(/\..*/, ".0123456789abcdef") : place}`);
  return { ctx, computer, phone, toServer, posts, code };
}
const SEND = { name: "Open the camera and send pictures" };

test("a phone sends stills straight to the computer, after a press, and shows how long each step takes", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { ctx, computer, phone, toServer, posts, code } = await start(browser);
  await shot(computer, "computer-code");
  await noProblems(computer, "the computer with its code");
  await expect(phone.getByText("This sends what the camera sees to the computer with the code.")).toBeVisible();
  await expect(phone.getByText("They never go to the Knurl server.")).toBeVisible();
  await noProblems(phone, "the phone before the press");
  await shot(phone, "phone-before");
  // Nothing before the press: no camera, no connection.
  await phone.waitForTimeout(1000);
  expect(await phone.evaluate(() => (window as unknown as { cameras: number }).cameras)).toBe(0);
  expect(toServer).toEqual([]);

  await phone.getByRole("button", SEND).click();
  const looks = phone.getByText("The computer looks at the pictures. It sees a board with 1 dart.");
  await expect(looks).toBeVisible({ timeout: 20_000 });
  const numbers = phone.getByRole("region", { name: "What it measured" });
  const line = (name: string) => numbers.getByRole("listitem").filter({ hasText: name });
  await expect(line("The computer's page in view")).toContainText(
    /making \d+, sending \d+, opening \d+, looking \d+ ms/,
  );
  await expect(line("Another tab in front")).toContainText("not measured yet");
  await expect(numbers.getByText("Connection: straight to the computer, over your own network.")).toBeVisible();
  await expect(computer.getByText("The phone is connected.")).toBeVisible();
  await expect(computer.getByText(/\d+ pictures looked at/)).toBeVisible();
  await expect(code).toBeHidden();

  // Another tab in front: this browser never hides a page, so the page only hears that it is.
  await computer.evaluate(() => Object.defineProperty(document, "visibilityState", { value: "hidden" }));
  await expect(line("Another tab in front")).toContainText("ms for a look", { timeout: 10_000 });

  // The computer is gone, and comes back with the same code.
  const url = computer.url();
  await computer.goto("about:blank");
  await expect(phone.getByText("The computer gives no answer now.")).toBeVisible({ timeout: 10_000 });
  await expect(line("No answer at")).toContainText("no answer since then");
  await computer.goto(url);
  await expect(looks).toBeVisible({ timeout: 60_000 });
  await expect(line("No answer at")).toContainText(/\d+ seconds?$/);
  await shot(computer, "computer-connected");

  await phone.getByRole("button", { name: "Stop" }).click();
  const before = await sentStraight(phone);
  await phone.getByText("What is copied").click();
  const report = phone.locator(".speed-test__report");
  await expect(report).toContainText(/Phone: .+ · graphics chip: /);
  await expect(report).toContainText(/Computer: .+ · graphics chip: /);
  await expect(report).toContainText(/Model: knurl-darts-[\d.]+\.onnx, on the processor/);
  await expect(report).toContainText(/Stills: 830 x 830, \d+ KB/);
  await noProblems(phone, "the phone at the end");
  await shot(phone, "phone-end");
  await phone.waitForTimeout(1000);
  expect(await sentStraight(phone)).toBe(before);
  // Only what the two need to find each other.
  expect(Math.max(...toServer)).toBeLessThan(16_000);
  expect(posts).toEqual([]);
  // The service worker would load it for everyone.
  expect(await (await phone.request.get("/sw.js")).text()).not.toMatch(/assets\/(ComputerTest|speedTest)/);
  await ctx.close();
});

test("says so when the two can't reach each other, and sends nothing then", async ({ browser }) => {
  const { ctx, phone, toServer, posts } = await start(browser, {
    // As on a Wi-Fi that keeps its devices apart: the answer comes, and the connection doesn't.
    before: () => {
      RTCPeerConnection.prototype.setRemoteDescription = () => Promise.resolve();
    },
  });
  await phone.getByRole("button", SEND).click();
  await expect(phone.getByText("This phone and the computer can't reach each other.")).toBeVisible({ timeout: 20_000 });
  await expect(phone.getByText("No picture was sent, and Knurl doesn't send them another way.")).toBeVisible();
  await expect(phone.getByText("Connection: none, the two can't reach each other.", { exact: true })).toBeVisible();
  await noProblems(phone, "can't reach it");
  await shot(phone, "phone-unreachable");
  expect(await sentStraight(phone)).toBe(0);
  expect(Math.max(...toServer)).toBeLessThan(16_000);
  expect(posts).toEqual([]);
  await ctx.close();
});

test("sends nothing to another screen in the same room", async ({ browser }) => {
  const { ctx, computer, phone } = await start(browser, { otherKey: true });
  await phone.getByRole("button", SEND).click();
  // It was there, and didn't have the key of the code.
  await expect(computer.getByText(/The phone is (connected|gone)/)).toBeVisible({ timeout: 20_000 });
  await expect(phone.getByText("This code isn't right. Scan the code on the computer again.")).toBeVisible();
  await phone.waitForTimeout(3000);
  await expect(phone.getByText("This code isn't right.")).toBeVisible();
  expect(await sentStraight(phone)).toBe(0);
  await ctx.close();
});

test("goes on saying why when the model stops, until the computer's page is loaded again", async ({ browser }) => {
  const { ctx, computer, phone } = await start(browser);
  await phone.getByRole("button", SEND).click();
  const looks = phone.getByText("The computer looks at the pictures.");
  await expect(looks).toBeVisible({ timeout: 20_000 });
  await computer.evaluate(() => {
    window.createImageBitmap = () => Promise.reject(new Error("the chip stopped"));
  });
  await expect(phone.getByText("The computer can't look at the pictures. Load the page there again.")).toBeVisible();
  // Longer than it waits for an answer.
  await phone.waitForTimeout(3000);
  await expect(phone.getByText("the chip stopped")).toBeVisible();
  await expect(phone.getByText("The computer gives no answer now.")).toBeHidden();
  await computer.reload();
  await expect(looks).toBeVisible({ timeout: 30_000 });
  await expect(phone.getByText("the chip stopped")).toBeHidden();
  await ctx.close();
});

test("finds the computer again when that went away without a word, and when it doesn't say who it is", async ({
  browser,
  playwright,
}) => {
  test.setTimeout(120_000);
  const pcs = await playwright.chromium.launch();
  const { ctx, computer, phone } = await start(browser, {
    pcs,
    // The phone's browser doesn't say that a connection is over: that can take it a minute.
    before: () => {
      for (const type of [RTCPeerConnection, RTCDataChannel]) {
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const add = type.prototype.addEventListener;
        type.prototype.addEventListener = function (this: EventTarget, name: string, ...more: [never]) {
          if (name !== "close" && name !== "iceconnectionstatechange") add.call(this as never, name, ...more);
        };
      }
    },
  });
  // First it is connected, and hears nothing.
  await computer.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { send } = RTCDataChannel.prototype;
    RTCDataChannel.prototype.send = () => undefined;
    Object.assign(window, { speak: () => (RTCDataChannel.prototype.send = send) });
  });
  await phone.getByRole("button", SEND).click();
  await expect(computer.getByText("The phone is connected.")).toBeVisible({ timeout: 20_000 });
  expect(await sentStraight(phone)).toBe(0);
  await computer.evaluate(() => void (window as unknown as { speak: () => void }).speak());
  const looks = phone.getByText("The computer looks at the pictures.");
  await expect(looks).toBeVisible({ timeout: 20_000 });

  // Its browser stops at once, without closing anything.
  const url = computer.url();
  const pc = computer.context();
  await computer.goto("chrome://crash").catch(() => undefined);
  const silent = phone.getByText("The computer gives no answer now.");
  await expect(silent).toBeVisible({ timeout: 10_000 });
  await (await pc.newPage()).goto(url);
  await expect(looks).toBeVisible({ timeout: 45_000 });
  await expect(silent).toBeHidden();
  await expect(phone.getByRole("listitem").filter({ hasText: "No answer at" })).toContainText(/\d+ seconds$/);
  await ctx.close();
  await pcs.close();
});

test("gets round a browser that hears late that the graphics chip is done", async ({ browser, playwright }) => {
  // A chip in software. This browser hears from it at once, until the page below makes it as late as Firefox before 164.
  const pcs = await playwright.chromium.launch({
    args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
  });
  const late = (ctx: BrowserContext) =>
    ctx.addInitScript(() => {
      type Waits = (...all: unknown[]) => Promise<unknown>;
      const { GPUQueue, GPUBuffer } = window as unknown as Record<string, { prototype: Record<string, Waits> }>;
      const page = Object.assign(window, { orders: 0 });
      let done: (() => void)[] = [];
      const look = () => {
        for (const say of done.splice(0)) say();
      };
      setInterval(look, 100);
      for (const [on, name] of [
        [GPUQueue, "onSubmittedWorkDone"],
        [GPUBuffer, "mapAsync"],
      ] as const) {
        const before = on!.prototype[name]!;
        on!.prototype[name] = async function (...all) {
          const value = await before.apply(this, all);
          await new Promise<void>((say) => (done = [...done, say]));
          return value;
        };
      }
      const submit = GPUQueue!.prototype.submit!;
      GPUQueue!.prototype.submit = function (...all) {
        if ((all[0] as unknown[]).length === 0) page.orders++;
        const value = submit.apply(this, all);
        queueMicrotask(look);
        return value;
      };
    });
  const { ctx, computer, phone } = await start(browser, { pcs, beforePc: late });
  await expect(
    computer.getByText(/This browser hears late .+: after \d+ ms\. This page gets round that: \d+ ms\./),
  ).toBeVisible();
  await phone.getByRole("button", SEND).click();
  await expect(phone.getByText("The computer looks at the pictures.")).toBeVisible({ timeout: 20_000 });
  await expect(phone.getByText(/The browser there hears late .+ This page gets round that/)).toBeVisible();
  await phone.waitForTimeout(3000);
  await phone.getByRole("button", { name: "Stop" }).click();
  await shot(phone, "phone-late-chip");
  await shot(computer, "computer-late-chip");
  const report = phone.locator(".speed-test__report");
  await expect(report).toContainText(/on the graphics chip/);
  await expect(report).toContainText(/Waiting for the graphics chip: \d+ ms, with the way around it \d+ ms: used/);
  // Nothing goes to the chip when nothing is looked at.
  const orders = () => computer.evaluate(() => (window as unknown as { orders: number }).orders);
  await phone.waitForTimeout(500);
  const before = await orders();
  expect(before).toBeGreaterThan(10);
  await phone.waitForTimeout(1000);
  expect(await orders()).toBe(before);
  await ctx.close();
  await pcs.close();
});
