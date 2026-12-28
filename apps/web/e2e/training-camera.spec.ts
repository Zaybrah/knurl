/** A phone that makes training pictures while the camera model scores, and sends them to a server that takes them. */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { unpackPicture } from "@knurl/protocol/training";
import { expect, test, type Page } from "@playwright/test";
import { PICTURES, trainingPhone as open } from "./training-phone";
import { asOwner, TRAINING_URL, trainingServer } from "./training-server";

test.describe("training pictures on the camera page", () => {
  let server: Awaited<ReturnType<typeof trainingServer>>;
  test.beforeEach(async () => {
    server = await trainingServer();
  });
  test.afterEach(() => server.stop());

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
    await expect.poll(p.stored, { timeout: 15_000 }).toEqual([
      ["empty", 0, false],
      ["dart", 0, false],
    ]);
    const [empty, first] = p.sent;
    expect(empty!.info).toMatchObject({ room: p.room, game: p.game, tips: [] });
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
      ["empty", 0, false],
      ["dart", 0, false],
      ["person", 0, false],
    ]);

    // The phone points at the wall. Someone changes the score, and that is the whole view.
    await p.away(true);
    await p.camera.waitForTimeout(500);
    await p.remote({ type: "throw", dart: { segment: "S5" } });
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(4);
    expect((await p.stored())[3]).toEqual(["person", 0, true]);
    expect(p.sent[3]!.info).toMatchObject({ board: null, tips: [] });
    // Back, and gone again for more than ten seconds.
    await expect(p.camera.getByTestId("detector-status")).toHaveText("Board not in view");
    await p.away(false);
    await expect(p.camera.getByTestId("detector-status")).toHaveText("Take the darts out");
    await p.away(true);
    await p.camera.waitForTimeout(8000);
    expect(p.sent).toHaveLength(4);
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(5);
    expect((await p.stored())[4]).toEqual(["no-board", 0, true]);
    await p.ctx.close();
  });

  test("makes no picture until everyone is told, and then still one of the dart that is in the board", async ({
    browser,
  }) => {
    const p = await open(browser);
    /** The server's news that this phone saves pictures, for as long as it is held back. */
    let held: (() => void)[] | null = [];
    await p.camera.routeWebSocket(/\/ws$/, (page) => {
      const server = page.connectToServer();
      server.onMessage((m) => {
        const isNews = String(m).includes('"type":"members"') && String(m).includes('"pictures":true');
        if (held && isNews) held.push(() => page.send(m));
        else page.send(m);
      });
    });
    /** When each picture was made. */
    const made: number[] = [];
    p.camera.on("request", (r) => {
      if (r.url().endsWith("/api/training/pictures"))
        made.push(Date.now() - unpackPicture(r.postDataBuffer()!)!.info.age);
    });
    await p.go();
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    expect(held.length).toBeGreaterThan(0);
    await p.camera.waitForTimeout(3000);
    expect(p.sent).toEqual([]);
    const told = Date.now();
    held.forEach((tell) => tell());
    held = null;
    await expect.poll(p.stored, { timeout: 10_000 }).toEqual([["dart", 0, false]]);
    expect(p.sent[0]!.info).toMatchObject({ dart: 1, tips: [{ segment: "DB" }] });
    expect(made[0]).toBeGreaterThanOrEqual(told);
    // And what someone changes after it.
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await expect.poll(async () => (await p.stored()).slice(1)).toEqual([["person", 0, false]]);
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
    expect((await p.stored())[0]).toEqual(["empty", 0, false]);
    await p.ctx.close();
  });

  test("empties its queue after someone deleted everything, and goes on with new pictures", async ({ browser }) => {
    const p = await open(browser);
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.go();
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBe(1);
    await expect.poll(p.darts).toBe(1);
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(1000);
    // These wait on the phone, and the server never had them. Then everything is deleted.
    await asOwner("DELETE", "/pictures");
    await p.camera.unroute(PICTURES);
    p.sent.length = 0;
    await p.camera.reload();
    const deletes = () =>
      p.camera.evaluate(() => (JSON.parse(localStorage.getItem("knurl.training")!) as { deletes: number }).deletes);
    await expect.poll(deletes, { timeout: 15_000 }).toBeGreaterThan(p.deletes);
    const now = await deletes();
    await p.remote({ type: "undo" });
    await expect.poll(p.stored, { timeout: 15_000 }).toContainEqual(["person", 0, false]);
    // Of those that waited, at most one was sent before the phone heard of it, and that was refused. All that is
    // stored was made after it.
    const numbers = p.sent.map((x) => x.info.deletes);
    const old = numbers.filter((n) => n !== now);
    expect(old.length).toBeLessThanOrEqual(1);
    expect((await p.stored()).length).toBeLessThanOrEqual(numbers.length - old.length);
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
    await expect.poll(waiting).toBe(2);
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

  test("makes no picture on a phone where the switch is off", async ({ browser }) => {
    const p = await open(browser, { saving: false });
    await p.go();
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(2000);
    expect(p.sent).toEqual([]);
    const databases = await p.camera.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    expect(databases).not.toContain("knurl-training");
    // Not even the code for it is loaded.
    const loaded = await p.camera.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name));
    expect(loaded.filter((url) => url.includes("trainingSession"))).toEqual([]);
    await p.ctx.close();
  });
});
