/** A phone that shows its camera on the TV. The TV is a stand-in here: a screen that answers. SHOTS=<folder> */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

const PORT = Number(process.env.E2E_PORT ?? 18732) + 3;
let server: ReturnType<typeof spawn>;
test.beforeAll(async () => {
  server = spawn(process.execPath, ["../server/dist/main.js"], {
    env: {
      ...process.env,
      ...{ PORT: String(PORT), HOST: "127.0.0.1", DATABASE_PATH: ":memory:", PUBLIC_DIR: "dist", LOG_LEVEL: "warn" },
      ...{ CAMERA_ON_TV: "true", ROOMS_PER_MINUTE: "1000" },
    },
    stdio: "ignore",
  });
  const isUp = () =>
    fetch(`http://127.0.0.1:${PORT}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(isUp, { timeout: 10_000 }).toBe(true);
});
test.afterAll(() => void server.kill());
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/on-tv-${name}.png` });
};

interface Screen {
  heard: { kind: string; reason?: string }[];
  /** Pictures shown so far, and how large they are. */
  shown: () => [pictures: number, side: number];
  /** The colour in the middle, and at the edge of the picture. */
  colours: () => number[][];
  leave: () => void;
}

/** A screen that joins the room from its own page, and shows the video or says that it can't. */
async function screen(page: Page, code: string, name: string, cant?: "unsupported" | "no-room") {
  await page.evaluate(
    async ([room, key, reason]) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      const video = Object.assign(document.createElement("video"), { muted: true });
      const heard: Screen["heard"] = [];
      let pc: RTCPeerConnection | null = null;
      const screens = ((window as unknown as { screens?: Record<string, Screen> }).screens ??= {});
      screens[key] = {
        heard,
        shown: () => [video.getVideoPlaybackQuality().totalVideoFrames, video.videoWidth],
        colours: () => {
          const c = Object.assign(document.createElement("canvas"), { width: 100, height: 100 }).getContext("2d")!;
          c.drawImage(video, 0, 0, 100, 100);
          return [
            [50, 50],
            [50, 15],
            [2, 2],
          ].map(([x, y]) => [...c.getImageData(x!, y!, 1, 1).data.slice(0, 3)]);
        },
        leave: () => ws.close(),
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as {
          type: string;
          from: string;
          data: { kind: string; call: string; sdp: string; reason?: string };
        };
        if (m.type !== "video.signal") return;
        const { kind, call, sdp } = m.data;
        heard.push({ kind, ...(m.data.reason && { reason: m.data.reason }) });
        const say = (data: object) =>
          ws.send(JSON.stringify({ type: "video.signal", to: m.from, data: { call, ...data } }));
        if (kind !== "offer") return;
        if (reason) return say({ kind: "cant", reason });
        pc?.close();
        const mine = (pc = new RTCPeerConnection({ iceServers: [] }));
        mine.ontrack = ({ track }) => {
          video.srcObject = new MediaStream([track]);
          void video.play().then(() => {
            say({ kind: "shows", on: true });
            setInterval(() => pc === mine && ws.readyState === 1 && say({ kind: "shows", on: true }), 5000);
          });
        };
        void (async () => {
          await mine.setRemoteDescription({ type: "offer", sdp });
          await mine.setLocalDescription(await mine.createAnswer());
          await new Promise<void>((r) => {
            if (mine.iceGatheringState === "complete") r();
            mine.onicecandidate = (c) => c.candidate || r();
          });
          say({ kind: "answer", sdp: mine.localDescription!.sdp });
        })();
      };
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "scoreboard" }));
    },
    [code, name, cant] as const,
  );
  const get = <T>(what: string) =>
    page.evaluate(
      ([key, name]) => {
        const s = (window as unknown as { screens: Record<string, Record<string, unknown>> }).screens[key]!;
        const v = s[name];
        return (typeof v === "function" ? (v as () => unknown)() : v) as never;
      },
      [name, what] as const,
    ) as Promise<T>;
  return {
    heard: () => get<Screen["heard"]>("heard"),
    shown: () => get<[number, number]>("shown"),
    colours: () => get<number[][]>("colours"),
    leave: () => get<void>("leave"),
  };
}

/** A phone that counts, and its settings open. The real TV page of the room is closed: it can't show it yet. */
async function start(browser: Browser, o: Parameters<typeof phone>[1] = {}) {
  const p = await phone(browser, { chose: "model", dart: false, ...o });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.start();
  const remote = await p.ctx.newPage();
  await remote.goto(`/r/${p.code}/remote`);
  await p.tv.goto("/privacy");
  await p.camera.getByText("Camera settings").click();
  const toggle = p.camera.getByRole("switch", { name: "Show on the TV" });
  return {
    ...{ ...p, remote, toggle },
    line2: p.camera.getByTestId("on-tv-line"),
    sign: p.camera.getByTestId("on-tv-sign"),
  };
}

test("shows the board on one screen, only during a game, and says so on the phone", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser, { viewport: SIZES["320x568"] });
  await expect(p.toggle).not.toBeChecked();
  await expect(p.sign).toHaveCount(0);
  await noProblems(p.camera, "off");
  await p.toggle.click();
  await expect(p.line2).toHaveText("No TV in this room yet.");
  await expect(p.sign).toHaveText("Not on TV");

  const old = await screen(p.tv, p.code, "old", "unsupported");
  await expect(p.line2).toHaveText("This TV can't show live video.");
  const tv = await screen(p.tv, p.code, "tv");
  await expect(p.line2).toHaveText("On one screen now. To use another, close Knurl on that screen first.", {
    timeout: 20_000,
  });
  await expect(p.sign).toHaveText("On TV");
  await noProblems(p.camera, "on");
  await p.toggle.scrollIntoViewIfNeeded();
  await shot(p.camera, "on-320");
  // A square with the whole board in it, and nothing of the wall beyond.
  await expect.poll(async () => (await tv.shown())[0]).toBeGreaterThan(20);
  expect((await tv.shown())[1]).toBeGreaterThan(200);
  const [middle, ring, corner] = await tv.colours();
  expect(
    middle!.every((v) => v < 60),
    `the bull is black: ${String(middle)}`,
  ).toBe(true);
  expect(
    ring!.every((v) => v > 150),
    `then the light part: ${String(ring)}`,
  ).toBe(true);
  expect(corner![0]! - corner![2]!, `the wall in the corner: ${String(corner)}`).toBeGreaterThan(10);

  // The screen that can't isn't asked again, and counting goes on.
  expect((await old.heard()).map((m) => m.kind)).toEqual(["offer"]);
  await putDart(p.camera, true);
  await expect(p.camera.getByText("451").first()).toBeVisible();
  // After the game the pictures stop, and the screen knows why.
  p.remote.on("dialog", (d) => void d.accept());
  await p.remote.getByText("Game options").click();
  await p.remote.getByRole("button", { name: "End game" }).click();
  await expect(p.sign).toHaveText("On TV during games");
  await expect(p.line2).toBeEmpty();
  expect((await tv.heard()).at(-1)).toEqual({ kind: "stops", reason: "leg-over" });
  await p.camera.waitForTimeout(1000);
  const [pictures] = await tv.shown();
  await p.camera.waitForTimeout(1500);
  expect((await tv.shown())[0] - pictures).toBeLessThanOrEqual(1);
  await old.leave();
  await tv.leave();
  await p.ctx.close();
});

test("goes to the next screen when the first one leaves, and comes back after the board was out of view", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await start(browser);
  const [first, second] = [await screen(p.tv, p.code, "first"), await screen(p.tv, p.code, "second")];
  const said: string[] = [];
  p.camera.on("websocket", (ws) =>
    ws.on("framesent", ({ payload }) => {
      const m = JSON.parse(String(payload)) as { type: string; video?: boolean; data?: { kind: string } };
      if (m.video || m.data) said.push(m.data?.kind ?? "on");
    }),
  );
  await p.camera.reload();
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  await p.camera.getByText("Camera settings").click();
  await p.toggle.click();
  await expect(p.sign).toHaveText("On TV", { timeout: 20_000 });
  await expect.poll(async () => (await first.shown())[0]).toBeGreaterThan(5);
  expect(await second.heard()).toEqual([]);
  // The server passes nothing on before it knows which phone it is.
  expect(said.slice(0, 2)).toEqual(["on", "offer"]);
  expect(said.filter((s) => s === "offer")).toHaveLength(1);
  await first.leave();
  await expect(p.line2).toHaveText("On the TV now.", { timeout: 20_000 });
  await expect.poll(async () => (await second.shown())[0]).toBeGreaterThan(5);

  await p.see(false);
  await p.camera.waitForTimeout(8000);
  await expect(p.sign).toHaveText("On TV");
  await expect(p.line2).toHaveText("The TV shows it again when the board is in view.", { timeout: 6000 });
  await expect(p.sign).toHaveText("Not on TV");
  expect((await second.heard()).at(-1)).toEqual({ kind: "stops", reason: "no-board" });
  await p.see(true);
  await expect(p.sign).toHaveText("On TV");
  expect((await second.heard()).at(-1)).toEqual({ kind: "resumes" });
  const [pictures] = await second.shown();
  await expect.poll(async () => (await second.shown())[0]).toBeGreaterThan(pictures + 5);

  // It stays on over a reload, and off is off.
  await p.camera.reload();
  await expect(p.sign).toHaveText("On TV", { timeout: 40_000 });
  await p.camera.getByText("Camera settings").click();
  await p.toggle.click();
  await expect(p.sign).toHaveCount(0);
  await p.camera.reload();
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  await expect(p.sign).toHaveCount(0);
  await p.ctx.close();
});

test("the second phone takes over, and the first one says so", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser);
  const tv = await screen(p.tv, p.code, "tv");
  await p.toggle.click();
  await expect(p.sign).toHaveText("On TV", { timeout: 20_000 });
  const other = await p.ctx.newPage();
  await other.goto(`/r/${p.code}/camera`);
  await expect(other.getByTestId("detector-status")).toHaveText("Counting darts", { timeout: 30_000 });
  await other.getByText("Camera settings").click();
  await other.getByRole("switch", { name: "Show on the TV" }).click();
  await expect(other.getByTestId("on-tv-sign")).toHaveText("On TV", { timeout: 20_000 });
  await expect(p.toggle).not.toBeChecked();
  await expect(p.line2).toHaveText("The other camera is on the TV now.");
  await expect(p.sign).toHaveCount(0);
  expect((await tv.heard()).filter((m) => m.kind === "offer")).toHaveLength(2);
  await p.ctx.close();
});

for (const [what, breakIt] of Object.entries({
  "the browser can't make a connection": () => {
    window.RTCPeerConnection = function () {
      throw new DOMException("no connection to 192.168.7.7", "NotSupportedError");
    } as unknown as typeof RTCPeerConnection;
  },
  "the answer can't be used": () => {
    RTCPeerConnection.prototype.setRemoteDescription = () =>
      Promise.reject(new DOMException("a=candidate:1 1 udp 1 192.168.7.7 5000 typ host", "OperationError"));
  },
  "the square can't be drawn": () => {
    const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "drawImage")!.value as (
      ...args: unknown[]
    ) => void;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (this.canvas.width === 720) throw new DOMException("192.168.7.7", "InvalidStateError");
      draw.apply(this, args);
    };
  },
}))
  test(`counts on when ${what}, and reports it without an address`, async ({ browser }) => {
    test.setTimeout(120_000);
    const p = await start(browser);
    const reports: string[] = [];
    p.camera.on("request", (r) => r.url().endsWith("/api/client-errors") && reports.push(r.postData() ?? ""));
    await p.camera.evaluate(breakIt);
    await screen(p.tv, p.code, "tv");
    await p.toggle.click();
    await expect(p.sign).toHaveText("Not on TV");
    await expect(p.line2).toHaveText(/^(Can't reach the TV|The picture keeps dropping out)/, { timeout: 20_000 });
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    expect(reports.join("")).toContain("Camera on the TV:");
    expect(reports.join("")).not.toMatch(/192\.168|candidate/);
    await putDart(p.camera, true);
    await expect(p.camera.getByText("451").first()).toBeVisible();
    await expect(p.status).toHaveText("Counting darts");
    await p.ctx.close();
  });

test("measures the camera with one button, shows that it does, and gives a result to copy", async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await start(browser, { viewport: SIZES["320x568"] });
  await expect(p.camera.getByTestId("measure")).toHaveCount(0);
  await screen(p.tv, p.code, "tv");
  await p.camera.goto(`/r/${p.code}/camera?measure`);
  await expect(p.status).toHaveText("Counting darts", { timeout: 30_000 });
  await noProblems(p.camera, "before measuring");
  await shot(p.camera, "measure-before");
  await p.camera.getByRole("button", { name: "Start measuring" }).click();
  await expect(p.camera.getByText("Measuring, part 1 of 3: without video.")).toBeVisible();
  await expect(p.camera.getByTestId("measure-left")).toHaveText(/^4:5\d left\.$/);
  await noProblems(p.camera, "measuring");
  await shot(p.camera, "measuring");
  await p.camera.waitForTimeout(3000);
  await p.camera.getByRole("button", { name: "Stop measuring" }).click();
  const result = p.camera.getByLabel("The result");
  await expect(result).toHaveValue(
    /^Knurl: the camera with and without video\nWithout video, 0:0\d: [\d.]+ looks a second/,
  );
  await expect(result).toHaveValue(/\nBattery: (?!one moment).+\nBrowser: Mozilla/);
  expect(await result.inputValue()).not.toContain(p.code);
  await noProblems(p.camera, "measured");
  await shot(p.camera, "measured");
  await p.ctx.close();
});
