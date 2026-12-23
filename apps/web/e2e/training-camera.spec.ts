/** A phone that makes training pictures while the camera model scores, and sends them to a server that takes them. */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { unpackPicture, type TrainingPicture } from "@knurl/protocol/training";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";
import { addPhone, asOwner, playedRoom, TRAINING_URL, trainingServer } from "./training-server";

const PICTURES = "**/api/training/pictures";
/** As large as the stand-in model finds the board in a frame of 1920 x 1080, with the bull in its middle. */
const RING = { outer: 407, inner: 383 };

test.describe("training pictures on the camera page", () => {
  let server: Awaited<ReturnType<typeof trainingServer>>;
  test.beforeEach(async () => {
    server = await trainingServer();
  });
  test.afterEach(() => server.stop());

  /** A phone that scores with the model, with a drawn board for a camera, in a room where a game goes on. */
  async function open(browser: Browser, { trial = true } = {}) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      permissions: ["camera"],
      serviceWorkers: "block",
    });
    const body = Buffer.from(fakeModel({ blinded: true }));
    await ctx.route(`**/models/${manifest.file}`, (route) =>
      route.fulfill({ status: 200, contentType: "application/octet-stream", body }),
    );
    const helper = await ctx.newPage();
    const at = await playedRoom(helper);
    const phone = await addPhone();
    await helper.evaluate(
      ([key, on]) => {
        localStorage.setItem("knurl.cameraSource", "model");
        localStorage.setItem("knurl.training", JSON.stringify({ ...key, saving: true }));
        if (on) localStorage.setItem("knurl.training.trial", "on");
      },
      [phone, trial] as const,
    );
    await ctx.addInitScript(({ outer, inner }) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [1920, 1080];
      const c = canvas.getContext("2d")!;
      const page = Object.assign(window, { away: false });
      const disc = (r: number, colour: string) => {
        c.beginPath();
        c.arc(960, 540, r, 0, 7);
        c.fillStyle = colour;
        c.fill();
      };
      const draw = () => {
        c.fillStyle = page.away ? "#e9e4da" : "#5b4a3a";
        c.fillRect(0, 0, 1920, 1080);
        if (!page.away) {
          disc(500, "#111");
          disc(outer, "#2a8a52");
          disc(inner, "#e8dcc0");
        }
        // A live camera is never perfectly still, and never gives the same picture twice.
        c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
        c.fillRect(500 + 200 * Math.random(), 40 + 20 * Math.random(), 40, 40);
      };
      draw();
      setInterval(draw, 100);
      navigator.mediaDevices.getUserMedia = () => Promise.resolve(canvas.captureStream(10));
    }, RING);
    const camera = await ctx.newPage();
    const sent: { info: TrainingPicture; jpeg: Uint8Array; url: string }[] = [];
    camera.on("request", (r) => {
      if (!r.url().endsWith("/api/training/pictures")) return;
      sent.push({ ...unpackPicture(r.postDataBuffer()!)!, url: r.url() });
    });
    /** A person with a remote. */
    const remote = (message: object) =>
      helper.evaluate(
        async ([room, m]) => {
          const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
          await new Promise((r) => (ws.onopen = r));
          const joined = new Promise((r) => (ws.onmessage = r));
          ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "remote" }));
          await joined;
          ws.send(JSON.stringify(m));
          await new Promise((r) => setTimeout(r, 300));
          ws.close();
        },
        [at.room, message] as const,
      );
    const go = async () => {
      await camera.goto(`${TRAINING_URL}/r/${at.room}/camera`);
      await expect(camera.getByTestId("detector-status")).toHaveText("Ready", { timeout: 30_000 });
    };
    const stored = async () => {
      const { evenings } = (await (await asOwner("GET")).json()) as { evenings: { id: string }[] };
      if (!evenings[0]) return [];
      const res = await asOwner("GET", `/evenings/${evenings[0].id}`);
      const { pictures } = (await res.json()) as { pictures: { why: string; turn: number; whole: boolean }[] };
      return pictures.map((p) => [p.why, p.turn, p.whole]);
    };
    const away = (on: boolean) => camera.evaluate((a) => void Object.assign(window, { away: a }), on);
    /** How many darts the server has counted. */
    const darts = async () => {
      const res = await helper.request.get(`${TRAINING_URL}/api/rooms/${at.room}/games`);
      return ((await res.json()) as { games: { darts: number }[] }).games[0]!.darts;
    };
    return { ctx, camera, helper, sent, remote, go, stored, away, darts, ...at, ...phone };
  }

  /** The colours in the picture at a spot between the bull and one of the points: 1 is on the point itself. */
  const colours = (page: Page, jpeg: Uint8Array, points: { x: number; y: number }[], parts: number[]) =>
    page.evaluate(
      async ([bytes, spots, shares]) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const c = canvas.getContext("2d")!;
        c.drawImage(bitmap, 0, 0);
        const bull = {
          x: spots.reduce((sum, p) => sum + p.x, 0) / spots.length,
          y: spots.reduce((sum, p) => sum + p.y, 0) / spots.length,
        };
        const name = ([r, g, b]: Uint8ClampedArray) =>
          r! > 180 ? "cream" : g! > r! + 40 && g! > b! + 30 ? "green" : r! + g! + b! < 120 ? "black" : "wall";
        return {
          width: bitmap.width,
          height: bitmap.height,
          at: shares.map((s) =>
            spots.map((p) => name(c.getImageData(bull.x + s * (p.x - bull.x), bull.y + s * (p.y - bull.y), 1, 1).data)),
          ),
        };
      },
      [[...jpeg], points, parts] as const,
    );

  test("sends each dart, what someone changes, and the whole view when the board is gone", async ({ browser }) => {
    test.setTimeout(120_000);
    const p = await open(browser);
    await p.go();
    await expect.poll(p.stored, { timeout: 15_000 }).toEqual([["dart", 0, false]]);
    const [first] = p.sent;
    expect(first!.info).toMatchObject({ room: p.room, game: p.game, dart: 1, moved: false, model: manifest.file });
    expect(first!.info.tips).toMatchObject([{ segment: "DB" }]);
    expect(first!.url).not.toContain(p.key);
    // The board fills more than the frame can show around it, so this is all of the frame's height.
    const { width, height, at } = await colours(p.helper, first!.jpeg, first!.info.board!, [0.97, 0.99, 1.02, 1.3]);
    expect([width, height]).toEqual([1080, 1080]);
    // The points are on the outer edge of the double ring in the picture itself.
    expect(at[0]).toEqual(Array(4).fill("green"));
    expect(at[1]).toEqual(Array(4).fill("green"));
    expect(at[2]).toEqual(Array(4).fill("black"));

    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await expect.poll(p.stored).toEqual([
      ["dart", 0, false],
      ["person", 0, false],
    ]);

    // The phone points at the wall. Someone changes the score, and that is the whole view.
    await p.away(true);
    await p.camera.waitForTimeout(500);
    await p.remote({ type: "throw", dart: { segment: "S5" } });
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(3);
    expect((await p.stored())[2]).toEqual(["person", 0, true]);
    expect(p.sent[2]!.info).toMatchObject({ board: null, tips: [] });
    // Back, and gone again for more than ten seconds.
    await expect(p.camera.getByTestId("detector-status")).toHaveText("Board not in view");
    await p.away(false);
    await expect(p.camera.getByTestId("detector-status")).toHaveText("Ready");
    await p.away(true);
    await p.camera.waitForTimeout(8000);
    expect(p.sent).toHaveLength(3);
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(4);
    expect((await p.stored())[3]).toEqual(["no-board", 0, true]);
    await p.ctx.close();
  });

  test("scores the same when the server doesn't answer, and sends it after a reload", async ({ browser }) => {
    const p = await open(browser);
    await p.camera.route(PICTURES, () => new Promise(() => {}));
    await p.go();
    await expect(p.camera.getByTestId("camera-player")).toBeVisible();
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBe(1);
    await expect.poll(p.darts).toBe(1);
    // Tapping goes on too.
    await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect.poll(p.darts).toBe(2);
    expect(await p.stored()).toEqual([]);
    await p.camera.unroute(PICTURES);
    await p.camera.reload();
    await expect.poll(async () => (await p.stored()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect((await p.stored())[0]).toEqual(["dart", 0, false]);
    await p.ctx.close();
  });

  test("empties its queue after someone deleted everything, and goes on with new pictures", async ({ browser }) => {
    const p = await open(browser);
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.go();
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBe(1);
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(1000);
    // Two wait on the phone, which the server never had. Then everything is deleted.
    await asOwner("DELETE", "/pictures");
    await p.camera.unroute(PICTURES);
    p.sent.length = 0;
    await p.camera.reload();
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const deletes = () =>
      p.camera.evaluate(() => (JSON.parse(localStorage.getItem("knurl.training")!) as { deletes: number }).deletes);
    await expect.poll(deletes).toBeGreaterThan(p.deletes);
    const now = await deletes();
    await p.remote({ type: "undo" });
    await expect.poll(p.stored, { timeout: 15_000 }).toContainEqual(["person", 0, false]);
    // Of the two that waited, one was sent, and that was refused. All that is stored was made after it.
    const numbers = p.sent.map((x) => x.info.deletes);
    expect(numbers.filter((n) => n !== now)).toEqual([p.deletes]);
    expect((await p.stored()).length).toBeLessThanOrEqual(numbers.length - 1);
    await p.ctx.close();
  });

  test("throws away what waits when the phone is turned off, or gets another key", async ({ browser }) => {
    const p = await open(browser);
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.go();
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBe(1);
    const waiting = () =>
      p.helper.evaluate(async () => {
        if (!(await indexedDB.databases()).some((d) => d.name === "knurl-training")) return 0;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("knurl-training");
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(new Error("IndexedDB failed"));
        });
        if (!db.objectStoreNames.contains("pictures")) return (db.close(), 0);
        const count = await new Promise<number>((resolve) => {
          const r = db.transaction("pictures").objectStore("pictures").count();
          r.onsuccess = () => resolve(r.result);
        });
        db.close();
        return count;
      });
    await expect.poll(waiting).toBe(1);
    // The camera page stays open: it has to let go of its storage, and stop.
    // At /training, without the code: the phone is on, and is turned off.
    await p.helper.goto(`${TRAINING_URL}/training`);
    p.helper.once("dialog", (d) => void d.accept());
    await p.helper.getByRole("button", { name: "Turn off for this phone" }).click();
    await expect(p.helper.getByText("This phone is on.")).toHaveCount(0);
    await expect.poll(waiting).toBe(0);
    p.sent.length = 0;
    await p.camera.unroute(PICTURES);
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(3000);
    expect(p.sent).toEqual([]);
    expect(await waiting()).toBe(0);
    expect(await p.stored()).toEqual([]);
    // It still scores.
    expect(await p.darts()).toBe(2);
    await p.ctx.close();
  });

  test("makes no picture yet on a phone that is only turned on", async ({ browser }) => {
    const p = await open(browser, { trial: false });
    await p.go();
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(2000);
    expect(p.sent).toEqual([]);
    const databases = await p.camera.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    expect(databases).not.toContain("knurl-training");
    // Not even the code for it is loaded.
    const loaded = await p.camera.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name));
    expect(loaded.filter((url) => url.includes("training"))).toEqual([]);
    await p.ctx.close();
  });
});
