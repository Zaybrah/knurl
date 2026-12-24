/** The test page for live video from a phone to a TV (apps/server/src/video-test). SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { spawn } from "node:child_process";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const PORT = Number(process.env.E2E_PORT ?? 18732) + 2;
const URL = `http://127.0.0.1:${PORT}`;
let server: ReturnType<typeof spawn>;
test.beforeAll(async () => {
  server = spawn(process.execPath, ["../server/dist/main.js"], {
    env: {
      ...process.env,
      ...{ PORT: String(PORT), HOST: "127.0.0.1", DATABASE_PATH: ":memory:", PUBLIC_DIR: "dist", LOG_LEVEL: "warn" },
      VIDEO_TEST: "true",
    },
    stdio: "ignore",
  });
  await expect
    .poll(
      () =>
        fetch(`${URL}/healthz`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
});
test.afterAll(() => void server.kill());

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/video-${name}.png` });
};
const noProblems = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};

/** A TV and a phone that has opened its QR code. `onPhone`: changed on the phone before its page starts. */
async function pair(browser: Browser, onPhone?: () => void, before?: (page: Page) => Promise<unknown>) {
  const tvs = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvs.newPage();
  const asked: string[] = [];
  for (const context of [tvs]) context.on("request", (r) => asked.push(r.url()));
  await before?.(tv);
  await tv.goto(`${URL}/api/tv`);
  const code = (await tv
    .locator("#code")
    .filter({ hasText: /^[A-Z2-9]{6}$/ })
    .textContent())!;
  const phones = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["camera"] });
  const phone = await phones.newPage();
  phones.on("request", (r) => asked.push(r.url()));
  if (onPhone) await phone.addInitScript(onPhone);
  await before?.(phone);
  await phone.goto(`${URL}/api/tv/phone#${code}`);
  await expect(phone.getByText(`Found the TV with code ${code}.`)).toBeVisible();
  const close = async () => {
    await phones.close();
    await tvs.close();
  };
  return { tv, phone, code, asked, close };
}

test("shows the phone's camera on the TV, straight from the phone, and says so on both", async ({ browser }) => {
  const { tv, phone, code, asked, close } = await pair(browser);
  await expect(tv.getByText("Your phone is here. Press Start on it.")).toBeVisible();
  await noProblems(tv);
  await shot(tv, "tv-code");
  // It says where the picture goes before the camera starts.
  await expect(
    phone.getByText("The picture goes straight to that TV and nowhere else", { exact: false }),
  ).toBeVisible();
  await noProblems(phone);
  await shot(phone, "phone-ready");
  await phone.getByRole("button", { name: "Start the camera" }).click();
  await expect(tv.locator("#result")).toHaveText(/^There is a picture, after \d+\.\d seconds\.$/, { timeout: 20_000 });
  await expect(phone.locator("#result")).toHaveText("The TV shows the picture.");
  await expect(tv.locator("#video")).toBeVisible();
  expect(await tv.locator("#video").evaluate((v: HTMLVideoElement) => v.videoWidth / v.videoHeight)).toBe(1);
  // The technical details of both, and no address in them.
  await expect(phone.locator("#details")).toHaveValue(
    /Phone\n[\s\S]*video: video\/\S+[\s\S]*TV\n[\s\S]*shown: \d+ pictures/,
    {
      timeout: 15_000,
    },
  );
  // The time goes on, also in what is copied.
  await expect(phone.locator("#why")).toHaveText(/It has been there for 0:(0[3-9]|1\d)\.$/, { timeout: 8000 });
  await expect(phone.locator("#details")).toHaveValue(/It has been there for 0:(0[3-9]|1\d)\.\n/);
  const details = await phone.locator("#details").inputValue();
  expect(details).not.toMatch(
    /(\d{1,3}\.){3}\d{1,3}(?!\d*[ .]\d* Safari)(?=[:\s])|[0-9a-f]{0,4}:[0-9a-f]{0,4}:[0-9a-f]{4}/i,
  );
  expect(details).not.toContain(code);
  await noProblems(phone);
  await shot(tv, "tv-picture");
  await shot(phone, "phone-running");
  // Nothing was asked of any other server.
  expect(asked.filter((url) => !url.startsWith(URL) && !url.startsWith("blob:"))).toEqual([]);

  // The picture freezes: the TV doesn't pretend that it's live.
  await phone.evaluate(() => clearInterval((window as unknown as { frames: number }).frames));
  await expect(tv.locator("#result")).toHaveText("The picture stopped.", { timeout: 15_000 });
  await expect(phone.locator("#result")).toHaveText("The picture stopped.");
  await phone.getByRole("button", { name: "Try again" }).click();
  await expect(phone.locator("#result")).toHaveText("The TV shows the picture.", { timeout: 20_000 });
  // Stop: the TV is ready for another try, with the same code.
  await phone.getByRole("button", { name: "Stop" }).click();
  await expect(tv.getByText("Your phone has stopped. You can use the same code again.")).toBeVisible();
  await expect(tv.locator("#code")).toHaveText(code);
  await close();
});

test("says after 15 seconds that they can't reach each other, and what is likely", async ({ browser }) => {
  // The phone gives no address at all, as when nothing gets through.
  const { tv, phone, close } = await pair(browser, () => {
    const sockets = WebSocket.prototype as unknown as { send: (data: string) => void };
    const send = sockets.send;
    sockets.send = function (data) {
      send.call(this, data.replace(/a=candidate:.*?\\r\\n/g, ""));
    };
  });
  await tv.evaluate(() => {
    // And doesn't get the TV's.
    const peers = RTCPeerConnection.prototype as unknown as { createAnswer: () => Promise<unknown> };
    const answer = peers.createAnswer;
    peers.createAnswer = function () {
      Object.defineProperty(this, "localDescription", { get: () => ({ sdp: "v=0\r\n" }) });
      return answer.call(this);
    };
  });
  const from = Date.now();
  await phone.getByRole("button", { name: "Start the camera" }).click();
  await expect(tv.locator("#result")).toHaveText("No picture after 15 seconds.", { timeout: 25_000 });
  expect(Date.now() - from).toBeGreaterThan(14_500);
  for (const page of [tv, phone]) await expect(page.locator("#why")).toContainText("one of them is on a guest network");
  await expect(phone.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(tv.locator("#video")).toBeHidden();
  await noProblems(tv);
  await shot(tv, "tv-no-picture");
  await shot(phone, "phone-no-picture");
  await close();
});

interface LateCamera {
  arrive: () => Promise<void>;
  /** Of every camera that has started. */
  tracks: MediaStreamTrack[];
}
const lateCamera = () => {
  const late = window as unknown as LateCamera;
  late.tracks = [];
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (asked) =>
    new Promise((give) => {
      late.arrive = async () => {
        const stream = await real(asked);
        late.tracks.push(...stream.getTracks());
        give(stream);
      };
    });
};
const cameras = async (phone: Page) => {
  await phone.evaluate(() => (window as unknown as LateCamera).arrive());
  await phone.waitForTimeout(500);
  return phone.evaluate(() => (window as unknown as LateCamera).tracks.map((t) => t.readyState));
};

test("a camera that comes on after Stop, or after the TV has gone, goes off at once", async ({ browser }) => {
  const { tv, phone, close } = await pair(browser, lateCamera);
  const begin = phone.getByRole("button", { name: "Start the camera" });
  await begin.click();
  await expect(phone.locator("#result")).toHaveText("Starting the camera...");
  await phone.getByRole("button", { name: "Stop" }).click();
  expect(await cameras(phone)).toEqual(["ended"]);
  await expect(begin).toBeVisible();
  await expect(tv.locator("#playing")).toBeHidden();
  // The next one is an ordinary one.
  await begin.click();
  expect(await cameras(phone)).toEqual(["ended", "live"]);
  await expect(phone.locator("#result")).toHaveText("The TV shows the picture.", { timeout: 20_000 });
  await phone.getByRole("button", { name: "Stop" }).click();
  await begin.click();
  await tv.close();
  await expect(phone.getByText("The TV has closed the test page.")).toBeVisible();
  expect(await cameras(phone)).toEqual(["ended", "ended", "ended"]);
  await close();
});

test("neither page uses an address outside the home that it is given", async ({ browser }) => {
  const outside = "a=candidate:9 1 udp 2122260223 203.0.113.50 5000 typ host";
  const used: string[] = [];
  const { phone, close } = await pair(browser, undefined, async (page) => {
    await page.exposeFunction("use", (sdp: string) => void used.push(sdp));
    await page.addInitScript(() => {
      const peers = RTCPeerConnection.prototype as unknown as {
        setRemoteDescription: (d: { sdp: string }) => Promise<void>;
      };
      const real = peers.setRemoteDescription;
      peers.setRemoteDescription = function (d) {
        (window as unknown as { use: (sdp: string) => void }).use(d.sdp);
        return real.call(this, d);
      };
    });
    // As if the server let it through.
    await page.routeWebSocket(/\/api\/tv\/ws/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((text) => {
        const m = JSON.parse(String(text)) as { sdp?: string };
        ws.send(JSON.stringify(m.sdp ? { ...m, sdp: `${m.sdp}${outside}\r\n` } : m));
      });
    });
  });
  await phone.getByRole("button", { name: "Start the camera" }).click();
  await expect(phone.locator("#result")).toHaveText("The TV shows the picture.", { timeout: 20_000 });
  expect(used).toHaveLength(2);
  expect(used.join("")).toContain("a=candidate:");
  expect(used.join("")).not.toContain("203.0.113.50");
  await close();
});

test("a wrong code that is still closing doesn't end the right one", async ({ browser }) => {
  const { phone, code, close } = await pair(browser);
  await phone.close();
  const other = await (await browser.newContext({ permissions: ["camera"] })).newPage();
  await other.addInitScript(() => {
    const real = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onclose")!;
    Object.defineProperty(WebSocket.prototype, "onclose", {
      set(this: WebSocket, f: (() => void) | null) {
        real.set!.call(this, f && (() => setTimeout(f, 1500)));
      },
    });
  });
  await other.goto(`${URL}/api/tv/phone#AAAAAA`);
  await expect(other.getByText("There is no TV with this code.", { exact: false })).toBeVisible();
  await other.getByLabel("The code on the TV").fill(code);
  await other.getByRole("button", { name: "Continue" }).click();
  await expect(other.getByText(`Found the TV with code ${code}.`)).toBeVisible();
  await other.waitForTimeout(2000);
  await expect(other.getByRole("button", { name: "Start the camera" })).toBeVisible();
  await other.context().close();
  await close();
});

test("says it when a browser can't do it, and when the code or the camera isn't right", async ({ browser }) => {
  const old = await browser.newPage();
  await old.addInitScript(() => {
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"])
      Object.defineProperty(window, name, { value: undefined });
  });
  await old.goto(`${URL}/api/tv`);
  await expect(old.getByRole("heading", { name: "This TV can't show live video." })).toBeVisible();
  await expect(old.locator("#browser")).toContainText("Browser: ");
  await shot(old, "tv-too-old");
  await old.close();

  const { tv, phone, code, close } = await pair(browser, () => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await phone.getByRole("button", { name: "Start the camera" }).click();
  await expect(phone.locator("#result")).toHaveText("The camera didn't start.");
  await expect(phone.locator("#why")).toContainText("Allow the camera for this site");
  // Typed in by hand: a wrong code, one that is in use, and after the TV has gone.
  const other = await (await browser.newContext({ permissions: ["camera"] })).newPage();
  await other.goto(`${URL}/api/tv/phone`);
  const type = async (typed: string) => {
    await other.getByLabel("The code on the TV").fill(typed);
    await other.getByRole("button", { name: "Continue" }).click();
  };
  await type("AAAAAA");
  await expect(other.getByText("There is no TV with this code.", { exact: false })).toBeVisible();
  await type(code.toLowerCase());
  await expect(other.getByText("Another phone is already using this code.")).toBeVisible();
  await tv.close();
  await expect(phone.getByText("The TV has closed the test page.")).toBeVisible();
  await other.close();
  await close();
});
