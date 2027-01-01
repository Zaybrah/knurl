/**
 * /send-darts: somebody with the owner's link sends photos of their own board and pictures of their darts in it. The stand-in
 * model only sees a dart in the bull, so the others are noticed by what changes. SHOTS=<folder> saves screenshots.
 */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { unpackBoardPicture, type BoardPicture } from "@knurl/protocol/board-session";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeModel, SMALL } from "./fake-model";
import { asOwner, TRAINING_URL, trainingServer } from "./training-server";

const PHONE = { width: 390, height: 844 };
const AI = "Factory and Anthropic";
const NARROW = { width: 320, height: 568 };
const SIDE = { width: 844, height: 390 };

const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS) return;
  const usual = page.viewportSize()!;
  for (const size of [PHONE, NARROW]) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `${process.env.SHOTS}/send-${name}-${size.width}.png`, fullPage: true });
  }
  await page.setViewportSize(usual);
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
  await page.setViewportSize(NARROW);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state} fits`).toBe(true);
  await page.setViewportSize(PHONE);
};

let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer(10, { TRAINING_AI: AI });
});
test.afterEach(() => server.stop());

const makeLink = async (sessions = 10) => {
  const res = await asOwner("POST", "/darts-link", { sessions, until: Date.now() + 3 * 24 * 3_600_000 });
  return ((await res.json()) as { token: string }).token;
};

interface Scene {
  /** Which of the darts are in it. */
  darts: number[];
  hand: boolean;
  /** The camera gives this many times 1080p. */
  size: number;
  /** The phone stands far away. */
  far: boolean;
  /** So long the camera takes to open. */
  opensIn: number;
}

/** A phone with a board in front of its camera. */
async function phone(browser: Browser, { gives4K = false, wideFirst = false } = {}) {
  const ctx = await browser.newContext({
    ...{ viewport: PHONE, isMobile: true, hasTouch: true, serviceWorkers: "block", permissions: ["camera"] },
  });
  const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true, small: true }));
  await ctx.route(`**/models/${manifest.file}`, (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body }),
  );
  await ctx.addInitScript(
    ([large, wideFirst, SMALL]) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [1920, 1080];
      const c = canvas.getContext("2d")!;
      const scene: Scene = { darts: [], hand: false, size: 1, far: false, opensIn: 0 };
      Object.assign(window, { scene });
      const board = (to: CanvasRenderingContext2D, x: number, y: number, ring: number) => {
        const part = (r: number, from: number, until: number, colour: string) => {
          to.beginPath();
          to.moveTo(x, y);
          to.arc(x, y, r, from, until);
          to.fillStyle = colour;
          to.fill();
        };
        part(ring * 1.33, 0, 7, "#181818");
        for (let i = 0; i < 20; i++) {
          const [a, b] = [((i - 0.5) * Math.PI) / 10, ((i + 0.5) * Math.PI) / 10];
          part(ring, a, b, i % 2 ? "#b8332a" : "#2a8a52");
          part(ring * 0.94, a, b, i % 2 ? "#1c1c1c" : "#d9cfae");
          part(ring * 0.63, a, b, i % 2 ? "#b8332a" : "#2a8a52");
          part(ring * 0.58, a, b, i % 2 ? "#1c1c1c" : "#d9cfae");
        }
        part(ring * 0.09, 0, 7, "#2a8a52");
        part(ring * 0.04, 0, 7, "#111");
      };
      Object.assign(window, { board });
      let nth = 0;
      const draw = () => {
        if (canvas.width !== 1920 * scene.size) [canvas.width, canvas.height] = [1920 * scene.size, 1080 * scene.size];
        c.setTransform(scene.size, 0, 0, scene.size, 0, 0);
        c.fillStyle = "#4b4038";
        if (scene.far) {
          // The wall further from the board is blue, for the stand-in model.
          c.fillStyle = "#00f";
          c.fillRect(0, 0, 1920, 1080);
          c.fillStyle = "#4b4038";
          c.fillRect(660, 240, 600, 600);
          c.translate(960 * (1 - SMALL), 540 * (1 - SMALL));
          c.scale(SMALL, SMALL);
        } else c.fillRect(0, 0, 1920, 1080);
        board(c, 960, 540, 407);
        for (const d of scene.darts) {
          // The first one is in the bull: that's the one that the model sees.
          const [x, y] = d === 0 ? [960, 540] : [760 + 110 * d, 380 + 40 * d];
          c.strokeStyle = "#c8ccd2";
          c.lineWidth = 12;
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x - 70, y - 90);
          c.stroke();
          c.fillStyle = "#2f6fd6";
          c.fillRect(x - 110, y - 140, 60, 60);
          if (d === 0) {
            c.fillStyle = "#fff";
            c.fillRect(x - 14, y - 14, 28, 28);
          }
        }
        if (scene.hand) {
          c.fillStyle = "#c99a7c";
          c.fillRect([700, 820, 620, 900][nth++ % 4]!, 300, 420, 780);
        }
        // A camera is never perfectly still.
        for (let i = 0; i < 40; i++) {
          c.fillStyle = `rgb(${90 * Math.random()} 60 60)`;
          c.fillRect(1920 * Math.random(), 30 * Math.random(), 3, 3);
        }
      };
      draw();
      setInterval(draw, 60);
      // As Chrome on Android: it takes the wide-angle one, and the main one is the first in number.
      const cameras = [
        { kind: "videoinput", deviceId: "wide", label: "camera2 2, facing back" },
        { kind: "videoinput", deviceId: "front", label: "camera2 1, facing front" },
        { kind: "videoinput", deviceId: "main", label: "camera2 0, facing back" },
      ];
      if (wideFirst) navigator.mediaDevices.enumerateDevices = () => Promise.resolve(cameras as MediaDeviceInfo[]);
      navigator.mediaDevices.getUserMedia = (asked) => {
        const stream = canvas.captureStream(20);
        if (wideFirst) {
          const id =
            ((asked?.video as MediaTrackConstraints).deviceId as { exact: string } | undefined)?.exact ?? "wide";
          const is = { label: cameras.find((c) => c.deviceId === id)!.label, getSettings: () => ({ deviceId: id }) };
          for (const [name, value] of Object.entries(is))
            Object.defineProperty(stream.getVideoTracks()[0]!, name, { value, configurable: true });
          scene.far = id === "wide";
        }
        Object.assign(window, { stopCamera: () => stream.getTracks().forEach((t) => t.stop()) });
        stream.getVideoTracks()[0]!.applyConstraints = () => {
          if (!large) return Promise.reject(new DOMException("no", "OverconstrainedError"));
          scene.size = 2;
          return Promise.resolve();
        };
        return new Promise((done) => setTimeout(() => done(stream), scene.opensIn));
      };
    },
    [gives4K, wideFirst, SMALL] as const,
  );
  const page = await ctx.newPage();
  const asked: string[] = [];
  const sent: BoardPicture[] = [];
  page.on("request", (r) => {
    asked.push(r.url());
    if (r.url().endsWith("/sessions/pictures")) sent.push(unpackBoardPicture(r.postDataBuffer()!)!.info);
  });
  const set = (next: Partial<Scene>) =>
    page.evaluate((s) => void Object.assign((window as unknown as { scene: Scene }).scene, s), next);
  /** A photo with the phone's own camera: with the board, or of something that is mostly light. */
  const photo = async (isLight = false) => {
    const bytes = await page.evaluate(async (light) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 1500, height: 2000 });
      const c = canvas.getContext("2d")!;
      c.fillStyle = light ? "#fff" : "#4b4038";
      c.fillRect(0, 0, 1500, 2000);
      const { board } = window as unknown as {
        board: (c: CanvasRenderingContext2D, x: number, y: number, r: number) => void;
      };
      board(c, 750, 1000, light ? 90 : 565);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/jpeg", 0.9));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, isLight);
    await page
      .getByTestId("send-photo")
      .setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(bytes) });
  };
  return { ctx, page, asked, sent, set, photo };
}
type Phone = Awaited<ReturnType<typeof phone>>;
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).click();

/** From the link until the phone stands, without photos. */
async function toTheStand({ page }: Phone, token: string) {
  await page.goto(`${TRAINING_URL}/send-darts#${token}`);
  await press(page, "Yes");
  await press(page, "No");
  for (let i = 1; i <= 4; i++) {
    await expect(page.getByText(`Photo ${i} of 4`)).toBeVisible();
    await press(page, "Skip this one");
  }
  await expect(page.getByTestId("send-stand")).toContainText("Good. Everything is in view.", { timeout: 30_000 });
}
const ready = (page: Page) =>
  expect(page.getByTestId("send-lamp")).toHaveText("I have a picture, throw on", { timeout: 15_000 });
/** The board is small in its picture, so the words have to fit beside it. */
const fits = async (page: Page, name: string) => {
  await page.setViewportSize(NARROW);
  const lamp = (await page.getByTestId("send-lamp").boundingBox())!;
  expect(lamp.y + lamp.height, name).toBeLessThan(NARROW.height);
  await page.setViewportSize(PHONE);
};
/** Somebody takes the darts out. */
async function takeOut({ set, page }: Phone) {
  await set({ hand: true });
  await page.waitForTimeout(700);
  await set({ hand: false, darts: [] });
}

test("somebody sends photos and five turns, sees them all before that, and deletes everything later", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const token = await makeLink();
  const p = await phone(browser);
  const { page, sent } = p;
  await page.goto(`${TRAINING_URL}/send-darts#${token}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Send darts from your own board");
  await expect(page.getByText(`So they also go to the makers of that service: ${AI}.`)).toBeVisible();
  await noProblems(page, "the yes");
  await shot(page, "yes");
  // Nothing is begun by looking at it.
  const overview = async () =>
    (await (await asOwner("GET")).json()) as {
      dartsLink: { used: number };
      visitors?: { evenings: { id: string; pictures: number; session: object }[] };
    };
  expect(await overview()).toMatchObject({ dartsLink: { used: 0 } });
  await press(page, "Yes");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Have you sent this board before?");
  await shot(page, "before");
  await press(page, "No");

  // The first photo, with a board that the model finds.
  await expect(page.getByText("Photo 1 of 4")).toBeVisible();
  await noProblems(page, "a photo");
  await shot(page, "photo-1");
  await p.photo();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Is the board sharp, and is nobody in the picture?",
    {
      timeout: 30_000,
    },
  );
  await shot(page, "photo-found");
  expect(sent).toEqual([]);
  // Without a connection it waits, and somebody can send it once there is one again.
  await page.route("**/sessions/pictures", (route) => route.abort());
  await press(page, "Use this photo");
  await expect(page.getByRole("status").filter({ hasText: "Not sent yet." })).toBeVisible();
  await shot(page, "photo-not-sent");
  await page.unroute("**/sessions/pictures");
  sent.length = 0;
  await press(page, "Try again now");
  await expect.poll(() => sent.map((s) => s.place)).toEqual(["photo-1"]);
  await expect(page.getByRole("button", { name: "Try again now" })).toHaveCount(0);
  // One without a board that it finds: then a person puts the square around it.
  await expect(page.getByText("Photo 2 of 4")).toBeVisible();
  await shot(page, "photo-2");
  await p.photo(true);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Put the square around the board", {
    timeout: 30_000,
  });
  for (let i = 0; i < 5; i++) await press(page, "Larger");
  await press(page, "To the left");
  await noProblems(page, "the square by hand");
  await shot(page, "photo-by-hand");
  await page.waitForTimeout(800);
  await press(page, "Use this");
  await expect
    .poll(() => sent.map((s) => [s.place, s.board === null]))
    .toEqual([
      ["photo-1", false],
      ["photo-2", true],
    ]);
  for (const nth of [3, 4]) {
    await expect(page.getByText(`Photo ${nth} of 4`)).toBeVisible();
    await press(page, "Skip this one");
  }

  // Where the phone stands.
  await expect(page.getByTestId("send-stand")).toContainText("Good. Everything is in view.", { timeout: 30_000 });
  await noProblems(page, "the stand");
  await shot(page, "stand");
  await press(page, "Start throwing");
  await expect(page.getByText("Turn 1 of 5")).toBeVisible();
  await ready(page);
  await expect(page.getByText("It's fine if you miss")).toBeVisible();
  await fits(page, "a turn");
  await noProblems(page, "a turn");
  await shot(page, "turn-1");
  // Three darts, of which the model only sees the first.
  for (const darts of [[0], [0, 1], [0, 1, 3]]) {
    await p.set({ darts });
    await expect(page.getByTestId("send-lamp")).toHaveText("Wait a moment");
    await ready(page);
  }
  // Somebody walks by. The darts are still in it, so it's still this turn.
  await p.set({ hand: true });
  await page.waitForTimeout(600);
  await p.set({ hand: false });
  await page.waitForTimeout(3500);
  await expect(page.getByText("Turn 1 of 5")).toBeVisible();
  await takeOut(p);
  for (const turn of [2, 3, 4, 5]) {
    await expect(page.getByText(`Turn ${turn} of 5`)).toBeVisible({ timeout: 15_000 });
    await ready(page);
    if (turn > 2) await shot(page, `turn-${turn}`);
    if (turn === 4) {
      await page.setViewportSize(SIDE);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/send-turn-4-side.png` });
      await page.setViewportSize(PHONE);
    }
    await p.set({ darts: [turn] });
    await expect(page.getByTestId("send-lamp")).toHaveText("Wait a moment");
    await ready(page);
    await takeOut(p);
  }

  // All of them, before any of them goes.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Take the phone in your hand", { timeout: 15_000 });
  expect(sent).toHaveLength(2);
  // Each with the empty board before it.
  await expect(page.getByRole("region", { name: "Turn 1" }).locator("img")).toHaveCount(4);
  for (const turn of [2, 3, 4, 5])
    await expect(page.getByRole("region", { name: `Turn ${turn}` }).locator("img")).toHaveCount(2);
  await noProblems(page, "looking");
  await shot(page, "look");
  await page.getByRole("button", { name: "Turn 1, picture 1" }).click();
  await shot(page, "look-one");
  await press(page, "Delete this picture");
  await expect(page.getByRole("region", { name: "Turn 1" }).getByRole("img")).toHaveCount(3);
  await press(page, "Send these pictures");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent. Thank you", { timeout: 15_000 });
  await expect(page.getByText("2 photos and the pictures of 5 turns.")).toBeVisible();
  await expect(page.getByText("An AI service marks the darts.")).toBeVisible();
  expect(sent.slice(2).map((s) => s.place)).toEqual([
    ...["turn-1-0", "turn-1-1", "turn-1-2"],
    ...[2, 3, 4, 5].flatMap((turn) => [`turn-${turn}-0`, `turn-${turn}-1`]),
  ]);
  await noProblems(page, "the end");
  await shot(page, "end");
  const [evening] = (await overview()).visitors!.evenings;
  expect(evening).toMatchObject({
    ...{ pictures: 13, session: { photos: 2, thrown: 5 } },
    told: { ai: [AI], all: true },
  });

  // Nothing secret in an address. And the same phone can always delete, also without the link.
  const phoneKey = await page.evaluate(
    () => JSON.parse(localStorage.getItem("knurl.training.off")!) as { key: string },
  );
  for (const secret of [token, phoneKey.key, evening!.id])
    expect(p.asked.filter((url) => !url.startsWith("blob:") && url.includes(secret))).toEqual([]);
  await asOwner("DELETE", "/darts-link");
  await page.evaluate(() => indexedDB.deleteDatabase("knurl-send-darts"));
  await page.goto(`${TRAINING_URL}/privacy`);
  await page.goto(`${TRAINING_URL}/send-darts`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What you sent");
  await shot(page, "there");
  const question = new Promise<string>((done) =>
    page.once("dialog", (d) => {
      done(d.message());
      void d.accept();
    }),
  );
  await page.getByRole("button", { name: /^Delete what you sent/ }).click();
  expect(await question).toBe(
    "Delete 2 photos and 6 pictures with your darts from the server? This can't be undone. Copies at Factory and Anthropic aren't deleted.",
  );
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deleted");
  expect((await overview()).visitors?.evenings ?? []).toEqual([]);
  await p.ctx.close();
});

test("goes on with a smaller picture, and after the page was closed, and stops with what was thrown", async ({
  browser,
}) => {
  const p = await phone(browser, { gives4K: true });
  const { page, sent } = p;
  await toTheStand(p, await makeLink());
  await press(page, "Start throwing");
  await ready(page);
  await p.set({ darts: [1] });
  await expect(page.getByTestId("send-lamp")).toHaveText("Wait a moment");
  await ready(page);
  // The camera falls back from 4K. It's still the same turn, and the board is large enough in it.
  await p.set({ size: 1 });
  await page.waitForTimeout(2000);
  await p.set({ darts: [1, 3] });
  await expect(page.getByTestId("send-lamp")).toHaveText("Wait a moment");
  await ready(page);
  await expect(page.getByText("Turn 1 of 5")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Go on where you were?");
  await expect(page.getByText("Nothing was sent yet. The pictures of 1 turn are still on this phone.")).toBeVisible();
  await noProblems(page, "going on");
  await shot(page, "go-on");
  await press(page, "Go on");
  // The phone has to be put back. Nobody knows what happened meanwhile, so the next turn begins, with an empty board.
  await expect(page.getByTestId("send-stand")).toContainText("Good. Everything is in view.", { timeout: 30_000 });
  await press(page, "Start throwing");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Take the darts out first");
  await expect(page.getByText("The pictures of turn 1 are kept. Then turn 2 begins.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next turn" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await noProblems(page, "a break");
  await shot(page, "take-out-first");
  await p.set({ darts: [] });
  await press(page, "The board is empty");
  await ready(page);
  await expect(page.getByText("Turn 2 of 5")).toBeVisible();
  // The camera stops, such as for a call. It can be started again here, and this turn had nothing yet.
  await page.evaluate(() => (window as unknown as { stopCamera: () => void }).stopCamera());
  await expect(title).toHaveText("The camera stopped", { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Next turn" })).toHaveCount(0);
  await press(page, "Stop");
  await expect(page.getByText("Stop throwing after 1 turn?")).toBeVisible();
  await press(page, "Throw on");
  await noProblems(page, "a camera that stopped");
  await shot(page, "camera-stopped");
  // It can take a while, and the page says so.
  await p.set({ opensIn: 2000 });
  await press(page, "Start the camera again");
  await expect(title).toHaveText("One moment");
  await expect(page.getByText("Getting the camera ready.")).toBeVisible();
  await noProblems(page, "a camera that opens again");
  await shot(page, "camera-opens-again");
  await expect(title).toHaveText("Take the darts out first", { timeout: 15_000 });
  await expect(page.getByText("Then turn 2 begins again.")).toBeVisible();
  await press(page, "The board is empty");
  await ready(page);
  await press(page, "Stop");
  await shot(page, "stop");
  await expect(page.getByText("Stop throwing after 1 turn?")).toBeVisible();
  await press(page, "Look at them");
  await press(page, "Send these pictures");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent. Thank you", { timeout: 15_000 });
  const places = sent.map((s) => s.place);
  expect(places).toEqual(["turn-1-0", "turn-1-1", "turn-1-2"]);
  // Each says how large the camera's picture was. The board isn't cut out smaller than it was in that.
  expect(sent.find((s) => s.place === "turn-1-1")!.from).toEqual({ width: 3840, height: 2160 });
  expect(sent.find((s) => s.place === "turn-1-2")!.from).toEqual({ width: 1920, height: 1080 });
  await p.ctx.close();
});

test("takes the main camera, asks to come closer without stopping anybody, and says what it waits for", async ({
  browser,
}) => {
  const p = await phone(browser, { wideFirst: true });
  const { page } = p;
  const title = page.getByRole("heading", { level: 1 });
  const stand = page.getByTestId("send-stand");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  // From the wide-angle one the board would be far away.
  await toTheStand(p, await makeLink());
  await expect(title).toHaveText("Put the phone where it can watch your board");
  // Too far for many darts: it says what that costs, and it can still be done.
  await p.set({ far: true });
  await expect(title).toHaveText("Move the phone closer, from the same side", { timeout: 15_000 });
  await expect(stand).toHaveText("Still too far away.");
  await expect(page.getByText("Put it about a third closer, until the board is as large as the circle.")).toBeVisible();
  await expect(page.getByText("In our first try, that was 1 in 3.")).toBeVisible();
  await expect(button("Start anyway")).toBeEnabled();
  await expect(button("Start throwing")).toHaveCount(0);
  await noProblems(page, "too far away");
  await shot(page, "too-far");
  await p.set({ size: 0.9 });
  await expect(page.getByText("Put it at about half the distance it has now")).toBeVisible();
  // Nearly: only a request.
  await p.set({ size: 1.3 });
  await expect(title).toHaveText("Move the phone a bit closer, from the same side");
  await expect(stand).toHaveText("Almost. A bit closer.");
  await expect(page.getByText("In our first try")).toHaveCount(0);
  await shot(page, "a-bit-closer");
  // A camera that stops before anybody threw doesn't look as good as it did.
  await p.set({ size: 1 });
  await page.evaluate(() => (window as unknown as { stopCamera: () => void }).stopCamera());
  await expect(stand).toHaveText("The camera stopped.", { timeout: 20_000 });
  await expect(button("Start throwing")).toBeDisabled();
  await press(page, "Start the camera again");
  await expect(stand).toHaveText("Good. Everything is in view.", { timeout: 20_000 });
  await p.set({ far: true });
  await expect(button("Start anyway")).toBeEnabled({ timeout: 15_000 });
  await page.waitForTimeout(800);
  // With a dart in the board, or something that the camera takes for one.
  await p.set({ darts: [0] });
  await press(page, "Start anyway");
  await expect(title).toHaveText("Take the darts out first", { timeout: 15_000 });
  await expect(button("The board is empty")).toBeVisible({ timeout: 15_000 });
  await p.set({ hand: true });
  await page.waitForTimeout(300);
  await press(page, "The board is empty");
  await expect(title).toHaveText("One moment");
  await expect(page.getByText("Then turn 1 begins.")).toBeVisible();
  await expect(button("The board is empty")).toHaveCount(0);
  await expect(button("Next turn")).toHaveCount(0);
  await expect(button("Stop")).toBeVisible();
  await shot(page, "one-moment");
  await expect(page.getByText("You can walk back: turn 1 begins by itself.")).toBeVisible();
  await noProblems(page, "one moment");
  await shot(page, "one-moment-long");
  await p.set({ hand: false, darts: [] });
  await ready(page);

  // Somebody is at the board for long: whoever stands at the line hears that it waits.
  await p.set({ hand: true });
  await expect(page.getByText("Wait for the check")).toBeVisible({ timeout: 8000 });
  await fits(page, "a turn that waits");
  await shot(page, "wait-for-the-check");
  await p.set({ hand: false });
  await ready(page);
  await expect(page.getByText("It's fine if you miss")).toBeVisible();

  // Stopped with a dart in the board: five more turns begin with an empty one.
  await p.set({ darts: [1] });
  await expect(page.getByTestId("send-lamp")).toHaveText("Wait a moment");
  await ready(page);
  await press(page, "Stop");
  await press(page, "Look at them");
  await press(page, "Send these pictures");
  await expect(title).toHaveText("Sent. Thank you", { timeout: 15_000 });
  const { visitors } = (await (await asOwner("GET")).json()) as { visitors: { evenings: { session: object }[] } };
  expect(visitors.evenings[0]!.session).toMatchObject({
    phone: { inApp: false, camera: { backs: 2, nth: 1, kind: "main", gave: { width: 1920, height: 1080 } } },
  });
  await press(page, "Throw five more");
  // The camera is opened again, and it's the main one from the start.
  await expect(button("Start throwing")).toBeEnabled({ timeout: 15_000 });
  await press(page, "Start throwing");
  await expect(title).toHaveText("Take the darts out first");
  await expect(page.getByText("Then turn 2 begins.", { exact: true })).toBeVisible();
  await p.ctx.close();
});

test("says what this page is for now: without a link, with one that is over, on a PC and after a no", async ({
  browser,
}) => {
  const p = await phone(browser);
  const { page } = p;
  const title = page.getByRole("heading", { level: 1 });
  const open = async (path: string) => {
    await page.goto(`${TRAINING_URL}/privacy`);
    await page.goto(`${TRAINING_URL}${path}`);
  };
  await open("/send-darts");
  await expect(page.getByText("You need a link for this page. Ask the owner of this server.")).toBeVisible();
  const token = await makeLink(1);
  await open(`/send-darts#${token}`);
  await press(page, "No");
  await expect(page.getByText("No pictures were sent. You can close this page.")).toBeVisible();
  expect(await page.evaluate(() => [localStorage.length, document.cookie])).toEqual([0, ""]);
  await asOwner("DELETE", "/darts-link");
  await open(`/send-darts#${token}`);
  await expect(page.getByText("This isn't open now. Ask who sent you the link.")).toBeVisible();
  await expect(title).toHaveText("Send darts from your own board");
  await p.ctx.close();

  const pc = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await pc.goto(`${TRAINING_URL}/send-darts#${await makeLink()}`);
  await expect(pc.getByRole("heading", { level: 1 })).toHaveText("Open this on your phone");
  await expect(pc.getByRole("img", { name: "QR code of this page" })).toBeVisible();
  if (process.env.SHOTS) await pc.screenshot({ path: `${process.env.SHOTS}/send-pc.png` });
  await pc.close();
});
