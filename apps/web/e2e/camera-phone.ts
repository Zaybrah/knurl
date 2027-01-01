/** A camera phone beside a TV, for tests about whether darts count. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import check20 from "@knurl/detector-onnx/check-20.json" with { type: "json" };
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { PROTOCOL_VERSION } from "@knurl/protocol";
import { segmentCenter, type Segment } from "@knurl/rules";
import { expect, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { dartsInScene } from "./drawn-dart";
import { fakeCheckModel, fakeModel, MARKS, SMALL } from "./fake-model";
import { apiRoom, expectOpen, handled } from "./helpers";

export const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/who-${name}.png` });
};
export const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};

/** The server gives the model that checks the 20. */
export const givesCheck = (route: Route) =>
  route.fulfill({ status: 200, contentType: "application/octet-stream", body: Buffer.from(fakeCheckModel()) });
/** The same for a board that is always asked about, also when it hangs straight. */
export const givesUnsureCheck = (route: Route) =>
  route.fulfill({
    ...{ status: 200, contentType: "application/octet-stream" },
    body: Buffer.from(fakeCheckModel({ knowsAll: true })),
  });

export const SIZES = { "390x844": { width: 390, height: 844 }, "320x568": { width: 320, height: 568 } };
export const QUESTION = "Who counts the darts?";

/**
 * A camera phone and a TV in a new room. `model`: whether the server has one. The camera sees a drawn board: `see` says
 * whether it is in view, and the stand-in model finds a dart in it with `dart`, as sure as `confidence`. `enoughLooks`:
 * with fewer looks a second the phone stops its video on the TV. None by default: this computer can be busy. `close`: the
 * model finds a board that is larger than the picture, so its numbers aren't in it. `only`: the one board in view, ours at
 * the right end of the picture or the neighbours' one in the middle; `shows` changes it. `at`: a room that is there
 * already, on another server, with the key of a board in it. `check`: what the server says when the page asks for the model
 * that checks the 20. Without it the page is told from outside what the check says (see drawn-dart.ts). `turned`: how far the
 * board really hangs turned then. `before`: does something with the browser before its first page. `query`: behind the
 * address of the camera page.
 */
export async function phone(
  browser: Browser,
  {
    viewport = SIZES["390x844"],
    model = true,
    dart = true,
    secure = true,
    allowed = true,
    chose = "",
    confidence = 0.9,
    enoughLooks = 0,
    close = false,
    /**
     * As Chrome on Android: it gives the wide-angle camera, in which the board is far away, and there is a main one. With
     * "refuses" that one doesn't open, and with "hangs" it gives no answer. After that the first one is busy for a few
     * seconds too.
     */
    wide = null as "opens" | "refuses" | "hangs" | null,
    only = null as "ours" | "theirs" | null,
    at = null as { url: string; room: string; key: string | null } | null,
    check = null as ((route: Route) => Promise<void>) | null,
    turned = 0,
    before = null as ((ctx: BrowserContext) => Promise<void>) | null,
    query = "",
  } = {},
) {
  const ctx = await browser.newContext({
    ...{ viewport, deviceScaleFactor: 2, permissions: ["camera"] },
    ...(at && { baseURL: at.url }),
  });
  await before?.(ctx);
  if (at?.key)
    await ctx.addInitScript(([name, key]) => localStorage.setItem(name, key), [
      `knurl.key.${at.room}`,
      at.key,
    ] as const);
  const body = Buffer.from(
    fakeModel({
      dart: "drawn",
      blinded: only ? "bull" : true,
      confidence,
      small: !only,
      ...(close && { radius: 0.45 }),
    }),
  );
  let downloads = 0;
  // Also without one: the server under test may have it.
  await ctx.route(`**/models/${manifest.file}`, (route) => {
    if (!model) return route.fulfill({ status: 404 });
    if (route.request().method() !== "HEAD") downloads++;
    return route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
  let checkDownloads = 0;
  await ctx.route(`**/models/${check20.file}`, (route) => {
    checkDownloads++;
    return check ? check(route) : route.fulfill({ status: 404 });
  });
  await dartsInScene(ctx, dart);
  if (check) await ctx.addInitScript(() => delete (window as { knurlSameTwenty?: unknown }).knurlSameTwenty);
  await ctx.addInitScript(
    ([source, https, mayUse, knurlEnoughLooks, only, small, marks, turned, wide]) => {
      Object.assign(window, { knurlEnoughLooks });
      if (source && !localStorage.getItem("knurl.cameraSource")) localStorage.setItem("knurl.cameraSource", source);
      if (!https) Object.defineProperty(window, "isSecureContext", { value: false });
      const canvas = document.createElement("canvas");
      // Wide enough for two boards that are clearly in another place: less than about half a board is a bump.
      [canvas.width, canvas.height] = [only ? 2160 : 1920, 1080];
      const c = canvas.getContext("2d")!;
      const page = Object.assign(window as unknown as { seesDart: () => boolean }, {
        away: false,
        small: false,
        frozen: false,
        cameras: 0,
        ...{ only, turned },
      });
      const disc = (r: number, colour: string) => {
        c.beginPath();
        c.arc(page.only === "ours" ? 1620 : page.only ? 1080 : 960, 540, r, 0, 7);
        c.fillStyle = colour;
        c.fill();
      };
      setInterval(() => {
        if (page.frozen) return;
        c.save();
        c.fillStyle = page.away ? "#e9e4da" : page.small ? "#00f" : "#5b4a3a";
        c.fillRect(0, 0, canvas.width, canvas.height);
        if (page.small && !page.away) {
          // The phone is far away. The wall further from the board is blue, for the stand-in model.
          c.fillStyle = "#5b4a3a";
          c.fillRect(650, 230, 620, 620);
          c.translate(960 * (1 - small), 540 * (1 - small));
          c.scale(small, small);
        }
        if (!page.away) {
          disc(500, "#111");
          disc(407, "#2a8a52");
          disc(383, "#e8dcc0");
          disc(20, page.seesDart() ? "#fff" : page.only ? "#10f" : "#111");
          // Where the points of the board really are.
          for (const [colour, at] of marks) {
            const a = ((at + page.turned) * Math.PI) / 180;
            c.fillStyle = colour;
            c.fillRect(960 + 407 * Math.sin(a) - 20, 540 - 407 * Math.cos(a) - 20, 40, 40);
          }
        }
        if (page.only === "theirs") {
          // Somebody in front of ours.
          c.fillStyle = "#39424e";
          c.fillRect(1660, 470, 420, 610);
          c.beginPath();
          c.arc(1870, 340, 120, 0, 7);
          c.fill();
        }
        c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
        c.fillRect(500 + 200 * Math.random(), 60, 40, 40);
        c.restore();
      }, 100);
      if (wide) {
        const all = [2, 1, 0].map((n) => ({
          ...{
            kind: "videoinput",
            deviceId: `camera ${n}`,
            label: `camera2 ${n}, facing ${n === 1 ? "front" : "back"}`,
          },
        }));
        navigator.mediaDevices.enumerateDevices = () => Promise.resolve(all as MediaDeviceInfo[]);
      }
      navigator.mediaDevices.getUserMedia = (asked) => {
        page.cameras++;
        if (!mayUse) return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
        const isMain = (asked?.video as MediaTrackConstraints).deviceId !== undefined;
        const busy = window as unknown as { busyUntil?: number };
        if (wide === "hangs" && isMain) {
          busy.busyUntil = performance.now() + 14_000;
          return new Promise<MediaStream>(() => undefined);
        }
        if (wide === "refuses" && isMain) busy.busyUntil = performance.now() + 4000;
        if (performance.now() < (busy.busyUntil ?? 0))
          return Promise.reject(new DOMException("Could not start video source", "NotReadableError"));
        const stream = canvas.captureStream(10);
        const streams = window as unknown as { streams?: MediaStream[] };
        streams.streams = [...(streams.streams ?? []), stream];
        if (wide) {
          page.small = !isMain;
          const label = `camera2 ${isMain ? 0 : 2}, facing back`;
          Object.defineProperty(stream.getVideoTracks()[0]!, "label", { value: label });
        }
        return Promise.resolve(stream);
      };
    },
    [chose, secure, allowed, enoughLooks, only, SMALL, check ? MARKS : [], turned, wide] as const,
  );
  const tv = await ctx.newPage();
  await tv.setViewportSize({ width: 1280, height: 720 });
  const code = at?.room ?? (await apiRoom(tv));
  await tv.goto(`/r/${code}/scoreboard`);
  const camera = await ctx.newPage();
  await camera.goto(`/r/${code}/camera${query}`);
  await expectOpen(camera);
  const start = async () => {
    await tv.getByRole("button", { name: "or set one up here" }).click();
    await tv.getByRole("button", { name: "Start game" }).click();
    // What is in the first picture after this is from before the game, and nobody throws that soon.
    await camera.waitForTimeout(1000);
  };
  return {
    ...{ ctx, tv, camera, code, start, key: at?.key },
    status: camera.getByTestId("detector-status"),
    line: camera.getByTestId("counting-line"),
    counts: camera.getByTestId("does-it-count"),
    bar: camera.getByTestId("phone-bar"),
    panel: camera.getByTestId("tapping-panel"),
    question: camera.getByRole("heading", { name: QUESTION }),
    downloads: () => downloads,
    checkDownloads: () => checkDownloads,
    /** The board really hangs so many degrees turned, whatever the model that counts makes of it. */
    turns: (turned: number) => camera.evaluate((t) => void Object.assign(window, { turned: t }), turned),
    cameras: () => camera.evaluate(() => (window as unknown as { cameras: number }).cameras),
    farther: () => camera.evaluate(() => void Object.assign(window, { small: true })),
    /** The camera gives no new pictures, as during a phone call. */
    freeze: (frozen: boolean) => camera.evaluate((f) => void Object.assign(window, { frozen: f }), frozen),
    /** Where the name is, after checking that all that is beside the picture fits there. */
    nameAt: async () => {
      const side = await camera.locator(".camera-side").evaluate((el) => {
        const [now, name] = [el.querySelector(".camera-now")!, el.querySelector(".camera-name")!].map((e) =>
          e.getBoundingClientRect(),
        ) as [DOMRect, DOMRect];
        const picture = document.querySelector(".camera-picture")!.getBoundingClientRect();
        return {
          free: name.top - now.bottom,
          below: el.lastElementChild!.getBoundingClientRect().bottom - picture.bottom,
          name: name.top + scrollY,
        };
      });
      expect(side.free, "between the line and the name").toBeGreaterThanOrEqual(0);
      expect(side.below, "below the picture").toBeLessThanOrEqual(0.5);
      return side.name;
    },
    see: (board: boolean) => camera.evaluate((b) => void Object.assign(window, { away: !b }), board),
    shows: (only: "ours" | "theirs") => camera.evaluate((o) => void Object.assign(window, { only: o }), only),
  };
}

/** Another device in the room of a camera phone, that says what the game is. */
export async function remoteOf(p: { tv: Page; code: string }) {
  await p.tv.evaluate(
    async ({ room, protocol }) => {
      const page = window as unknown as { sockets: Record<string, WebSocket>; game?: unknown };
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      page.sockets = { other: ws };
      ws.addEventListener("message", (e) => {
        const m = JSON.parse(String(e.data)) as { type: string; game: unknown };
        if (m.type === "state") page.game = m.game;
      });
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol, room, role: "remote" }));
    },
    { room: p.code, protocol: PROTOCOL_VERSION },
  );
  const say = (m: object) => handled(p.tv, "other", m);
  return {
    say,
    throws: async (...darts: Segment[]) => {
      for (const segment of darts) await say({ type: "throw", dart: { segment, ...segmentCenter(segment) } });
    },
    turns: () =>
      p.tv.evaluate(() =>
        (window as unknown as { game: { turns: { segment: string }[][] } }).game.turns.map((t) =>
          t.map((d) => d.segment).join(" "),
        ),
      ),
  };
}
