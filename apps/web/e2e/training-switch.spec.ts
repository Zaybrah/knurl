/** What people see of training pictures: the switch and the signs on the phone, and the line on the TV. SHOTS=<folder> */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { putDart } from "./drawn-dart";
import { trainingPhone, PICTURES } from "./training-phone";
import { TRAINING_URL, trainingServer } from "./training-server";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/switch-${name}.png` });
};
const noProblems = async (page: Page, state: string) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    state,
  ).toEqual([]);
};

test.describe("the switch for training pictures", () => {
  let server: Awaited<ReturnType<typeof trainingServer>>;
  test.beforeEach(async () => {
    server = await trainingServer();
  });
  test.afterEach(() => server.stop());

  type Phone = Awaited<ReturnType<typeof trainingPhone>>;
  const settings = (p: Phone) => p.camera.getByText("Camera settings", { exact: true }).click();
  const toggle = (p: Phone) => p.camera.getByRole("switch", { name: "Save training pictures" });
  const sign = (p: Phone) => p.camera.getByTestId("saving-pictures");
  const progress = (p: Phone) => p.camera.getByTestId("training-progress");
  const tv = async (p: Phone, viewport = { width: 1280, height: 720 }) => {
    const page = await p.ctx.newPage();
    await page.setViewportSize(viewport);
    await page.goto(`${TRAINING_URL}/r/${p.room}/scoreboard`);
    return page;
  };
  const camera = (page: Page) => page.getByTestId("device-camera");

  test("says on the phone and the TV that pictures are saved, and stops when it is turned off", async ({ browser }) => {
    const p = await trainingPhone(browser);
    const board = await tv(p);
    await expect(board.getByTestId("round")).toBeVisible();
    await p.go();
    await expect(sign(p)).toHaveText("Saving pictures");
    await expect(camera(board)).toHaveText("Camera saves pictures");
    // It makes room for it.
    await expect(board.getByTestId("round")).toHaveCount(0);
    await shot(board, "tv-game-1280");
    await noProblems(board, "TV");
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(2);
    await settings(p);
    await expect(toggle(p)).toBeChecked();
    await expect(progress(p)).toHaveText("2 sent · 0 waiting");
    expect((await toggle(p).locator("..").boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await noProblems(p.camera, "on");
    await shot(p.camera, "on-390");

    // The whole row is the target.
    await p.camera.getByText("Save training pictures", { exact: true }).click();
    await expect(p.camera.getByText("Off. No pictures are saved.")).toBeVisible();
    await expect(sign(p)).toHaveCount(0);
    await expect(camera(board)).toHaveText("Camera");
    await expect(board.getByTestId("round")).toBeVisible();
    await noProblems(p.camera, "off");
    await shot(p.camera, "off-390");
    p.sent.length = 0;
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(1500);
    expect(p.sent).toEqual([]);
    // It stays as it is, also after a reload. In a new turn: the camera would leave the rest of this one to people.
    await p.remote({ type: "takeout" });
    await p.go(true);
    await settings(p);
    await expect(toggle(p)).not.toBeChecked();
    await expect(sign(p)).toHaveCount(0);
    // This model counts its dart first: one seen while nothing may be made gives no pictures until the board is empty.
    await p.camera.waitForTimeout(1500);
    await toggle(p).check();
    await expect(camera(board)).toHaveText("Camera saves pictures");
    await p.remote({ type: "undo" });
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBeGreaterThan(0);
    // Someone who taps gets no pictures made, so nothing says so.
    await p.camera.getByLabel("Scoring source").selectOption("manual");
    await expect(sign(p)).toHaveCount(0);
    await expect(camera(board)).toHaveText("Camera: not counting");
    await p.ctx.close();
  });

  test("says that it saves only once its code is there, and that it stopped when that doesn't come", async ({
    browser,
  }) => {
    const CODE = "**/assets/trainingSession-*.js";
    const p = await trainingPhone(browser, { saving: false });
    const board = await tv(p);
    let arrive!: () => void;
    const there = new Promise<void>((resolve) => (arrive = resolve));
    await p.camera.route(CODE, async (route) => {
      await there;
      await route.continue();
    });
    await p.go();
    await settings(p);
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await toggle(p).check();
    await expect(progress(p)).toHaveText("Getting ready. No pictures yet.");
    await expect(sign(p)).toHaveText("Pictures starting");
    await expect(camera(board)).toHaveText("Camera");
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await noProblems(p.camera, "starting");
    await shot(p.camera, "starting-390");
    arrive();
    await expect(sign(p)).toHaveText("Saving pictures");
    await expect(camera(board)).toHaveText("Camera saves pictures");
    // What someone changes from now on isn't missed.
    await p.remote({ type: "undo" });
    await expect.poll(() => p.sent.map(({ info }) => info.why), { timeout: 15_000 }).toEqual(["person"]);

    await p.camera.unroute(CODE);
    await p.camera.route(CODE, (route) => route.abort());
    await p.go(true);
    await expect(sign(p)).toHaveText("Pictures stopped");
    await expect(camera(board)).toHaveText("Camera");
    await settings(p);
    await expect(progress(p)).toHaveText(
      "No pictures are saved: a part of the app couldn't be loaded. Scoring goes on. Reload the page to try again, best between games.",
    );
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await noProblems(p.camera, "not loaded");
    await shot(p.camera, "not-loaded-390");
    await p.ctx.close();
  });

  test("makes no picture when it is back in view, until the server answers", async ({ browser }) => {
    const p = await trainingPhone(browser);
    let deaf = false;
    await p.camera.routeWebSocket(/\/ws$/, (page) => {
      const server = page.connectToServer();
      server.onMessage((m) => {
        if (!deaf || !String(m).includes('"pong"')) page.send(m);
      });
    });
    await p.go();
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(2);
    p.sent.length = 0;
    deaf = true;
    await p.camera.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
    await p.remote({ type: "undo" });
    // Before the phone gives this connection up.
    await p.camera.waitForTimeout(1500);
    await expect(sign(p)).toHaveText("Saving pictures");
    expect(p.sent).toEqual([]);
    await p.ctx.close();
  });

  test("a phone that was never turned on shows nothing of it", async ({ browser }) => {
    const p = await trainingPhone(browser);
    await p.helper.evaluate(() => localStorage.removeItem("knurl.training"));
    await p.go();
    await settings(p);
    await expect(p.camera.getByText("Camera log", { exact: true })).toBeVisible();
    await expect(p.camera.getByText(/training/i)).toHaveCount(0);
    const loaded = await p.camera.evaluate(() => performance.getEntriesByType("resource").map((r) => r.name));
    expect(loaded.filter((url) => /training/i.test(url))).toEqual([]);
    await p.ctx.close();
  });

  test("deletes this phone's pictures, those that wait and those on the server", async ({ browser }) => {
    const p = await trainingPhone(browser);
    await p.go();
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(2);
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await settings(p);
    await expect(progress(p)).toContainText("2 sent · 1 waiting");
    await expect(p.camera.getByText("Turning this off deletes the picture that is waiting.")).toBeVisible();
    const button = p.camera.getByRole("button", { name: "Delete this phone's pictures" });
    const answer = () =>
      new Promise<string>((resolve) =>
        p.camera.once("dialog", (d) => {
          resolve(d.message());
          void d.accept();
        }),
      );
    // Without a connection only those on the phone go.
    await p.camera.route("**/api/training/phone**", (route) => route.abort());
    let question = answer();
    await button.click();
    expect(await question).toBe(
      "Delete all pictures from this phone, also those already sent? This can't be undone. Copies on the owner's computer aren't deleted at once.",
    );
    await expect(p.camera.getByRole("alert")).toHaveText(
      "The waiting pictures are deleted. The ones on the server aren't: there's no connection. Try again.",
    );
    await expect(progress(p)).toContainText("0 waiting");
    expect(await p.stored()).toHaveLength(2);
    await noProblems(p.camera, "not deleted");
    await p.camera.unroute("**/api/training/phone**");
    question = answer();
    await button.click();
    expect(await question).toContain("also the 2 already sent?");
    await expect(p.camera.getByTestId("training-said")).toHaveText("Deleted. New pictures will still be saved.");
    expect(await p.stored()).toEqual([]);
    await p.camera.unroute(PICTURES);
    await p.remote({ type: "undo" });
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(1);
    await p.ctx.close();
  });

  test("makes no picture without a connection to the room", async ({ browser }) => {
    const p = await trainingPhone(browser);
    await p.go();
    await expect.poll(p.stored, { timeout: 15_000 }).toHaveLength(2);
    await p.ctx.setOffline(true);
    await expect(p.camera.getByTestId("phone-bar")).toContainText("Offline");
    await expect(sign(p)).toHaveText("Pictures paused");
    await settings(p);
    await expect(progress(p)).toHaveText(
      "2 sent · 0 waiting. Paused: no connection to the room. Pictures go on when it's back.",
    );
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await shot(p.camera, "paused-390");
    // Long enough for a picture of the whole view, if it could.
    await p.away(true);
    await p.camera.waitForTimeout(14_000);
    await p.away(false);
    await p.ctx.setOffline(false);
    await expect(p.camera.getByTestId("connection")).toHaveText("Connected", { timeout: 15_000 });
    await expect(sign(p)).toHaveText("Saving pictures");
    await expect(progress(p)).toHaveText("2 sent · 0 waiting");
    expect(await p.stored()).toHaveLength(2);
    await p.ctx.close();
  });

  test("makes no picture before the room knows that it saves them", async ({ browser }) => {
    const p = await trainingPhone(browser);
    const board = await tv(p);
    let hold = true;
    await p.camera.routeWebSocket(/\/ws$/, (page) => {
      const server = page.connectToServer();
      page.onMessage((m) => {
        if (!hold || !String(m).includes('"camera.status"')) server.send(m);
      });
    });
    await p.go();
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(3000);
    // It hasn't heard that this phone uses the camera model at all.
    await expect(camera(board)).toHaveText("Camera: not counting");
    expect(p.sent).toEqual([]);
    // A dart that was seen meanwhile gives no pictures any more, so start afresh, in a new turn.
    hold = false;
    await p.remote({ type: "takeout" });
    await p.go(true);
    await putDart(p.camera, true);
    await expect.poll(() => p.sent.length, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect(camera(board)).toHaveText("Camera saves pictures");
    await p.ctx.close();
  });

  test("saves nothing while the switch can't be shown", async ({ browser }) => {
    const p = await trainingPhone(browser);
    const board = await tv(p);
    await p.camera.route("**/assets/TrainingPanel-*.js", (route) => route.abort());
    await p.go();
    await expect(sign(p)).toHaveText("Pictures stopped");
    await settings(p);
    await expect(p.camera.getByRole("alert")).toHaveText(
      "The switch for training pictures couldn't be loaded. Reload the page.",
    );
    await noProblems(p.camera, "no switch");
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await p.camera.waitForTimeout(3000);
    expect(p.sent).toEqual([]);
    await expect(camera(board)).toHaveText("Camera");
    await p.camera.unroute("**/assets/TrainingPanel-*.js");
    await p.remote({ type: "takeout" });
    await p.go(true);
    await expect(sign(p)).toHaveText("Saving pictures");
    await p.ctx.close();
  });

  test("can be turned off while someone scores by tapping, with what waits", async ({ browser }) => {
    const p = await trainingPhone(browser);
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.go();
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await settings(p);
    await expect(progress(p)).toContainText("2 waiting");
    await p.camera.getByLabel("Scoring source").selectOption("manual");
    await expect(toggle(p)).toBeChecked();
    await expect(p.camera.getByText("While you score by tapping, this phone makes no new pictures.")).toBeVisible();
    await expect(progress(p)).toContainText("2 waiting");
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await noProblems(p.camera, "tapping");
    await shot(p.camera, "tapping-390");
    await toggle(p).uncheck();
    await expect(p.camera.getByText("Off. No pictures are saved.")).toBeVisible();
    // Nothing is left to send after a reload either.
    await p.camera.unroute(PICTURES);
    await p.camera.reload();
    await toggle(p).check();
    await expect(progress(p)).toHaveText("0 sent · 0 waiting");
    await p.ctx.close();
  });

  test("never sends what waited when it was turned off, also when the page closes at that moment", async ({
    browser,
  }) => {
    const p = await trainingPhone(browser);
    /** How many wait on this phone, read from its storage. */
    const waiting = () =>
      p.camera.evaluate(async () => {
        if (!(await indexedDB.databases()).some((d) => d.name === "knurl-training")) return 0;
        const db = await new Promise<IDBDatabase>((resolve) => {
          const r = indexedDB.open("knurl-training");
          r.onsuccess = () => resolve(r.result);
        });
        const n = await new Promise<number>((resolve) => {
          const r = db.transaction("pictures").objectStore("pictures").count();
          r.onsuccess = () => resolve(r.result);
        });
        db.close();
        return n;
      });
    await p.camera.route(PICTURES, (route) => route.abort());
    await p.go();
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await settings(p);
    await expect(progress(p)).toContainText("2 waiting");
    await p.camera.getByLabel("Scoring source").selectOption("manual");
    // The page closes after "Off", and before anything is deleted: until then this one deletes nothing.
    await p.camera.evaluate(() => {
      const nothing = function (this: IDBObjectStore) {
        return this.count();
      };
      Object.assign(IDBObjectStore.prototype, { delete: nothing, clear: nothing });
    });
    await toggle(p).uncheck();
    await expect(p.camera.getByText("Off. No pictures are saved.")).toBeVisible();
    expect(await waiting()).toBe(2);
    await p.camera.unroute(PICTURES);
    p.sent.length = 0;
    await p.camera.reload();
    await expect(toggle(p)).not.toBeChecked();
    await expect.poll(waiting).toBe(0);
    await toggle(p).check();
    await expect(progress(p)).toHaveText("0 sent · 0 waiting");
    await p.camera.waitForTimeout(1500);
    expect(p.sent).toEqual([]);
    await expect(progress(p)).toHaveText("0 sent · 0 waiting");
    await p.ctx.close();
  });

  test("says that it stopped, on the phone and on the TV", async ({ browser }) => {
    const p = await trainingPhone(browser);
    const board = await tv(p);
    await p.camera.route(PICTURES, (route) => route.fulfill({ status: 507, json: { error: "No" } }));
    await p.go();
    await expect(sign(p)).toHaveText("Pictures stopped", { timeout: 15_000 });
    await expect(camera(board)).toHaveText("Camera");
    await settings(p);
    await expect(progress(p)).toHaveText(/^Stopped: the server has no room for more pictures\. Scoring goes on\./);
    await p.camera.getByTestId("training-panel").scrollIntoViewIfNeeded();
    await noProblems(p.camera, "stopped");
    await shot(p.camera, "stopped-390");
    await p.camera.unroute(PICTURES);
    await p.camera.getByRole("button", { name: "Try again" }).click();
    await expect(sign(p)).toHaveText("Saving pictures");
    await expect(camera(board)).toHaveText("Camera saves pictures");
    // The picture that waited, and often the next one right after it.
    await expect.poll(async () => (await p.stored()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    // After a stop no dart is trusted until the board was empty. So start afresh, in a new turn.
    await expect.poll(p.darts, { timeout: 15_000 }).toBe(1);
    await p.remote({ type: "takeout" });
    await p.go(true);
    await settings(p);
    // The owner removes the phone.
    await p.camera.route(PICTURES, (route) => route.fulfill({ status: 401, json: { error: "No" } }));
    await p.remote({ type: "throw", dart: { segment: "T20" } });
    await expect(sign(p)).toHaveText("Pictures stopped", { timeout: 15_000 });
    const panel = p.camera.getByTestId("training-panel");
    await expect(panel).toHaveText("This phone is off. It may no longer send pictures. Turn it on again at /training.");
    await expect(panel.locator("input, button")).toHaveCount(0);
    await p.ctx.close();
  });

  for (const [name, viewport] of [
    ["320", { width: 320, height: 568 }],
    ["landscape", { width: 667, height: 375 }],
  ] as const)
    test(`both signs fit, and the board stays where it is: ${name}`, async ({ browser }) => {
      const p = await trainingPhone(browser, { viewport });
      await p.go();
      await expect(sign(p)).toHaveText("Saving pictures");
      const board = p.camera.locator("svg.k-board");
      const before = await board.boundingBox();
      await expect(sign(p)).toBeInViewport({ ratio: 1 });
      await shot(p.camera, `sign-${name}`);
      await settings(p);
      await p.camera.getByText("Camera log", { exact: true }).click();
      await p.camera.getByRole("button", { name: "Start recording" }).click();
      await settings(p);
      await p.camera.evaluate(() => scrollTo(0, 0));
      const box = p.camera.locator(".camera-signs");
      await expect(box).toHaveText("Saving picturesRecording log");
      await expect(box).toBeInViewport({ ratio: 1 });
      expect((await box.boundingBox())!.height).toBe(40);
      if (name === "320") {
        expect(await board.boundingBox()).toEqual(before);
        // Clear of "Camera settings" beside it.
        const words = await p.camera.locator(".camera-settings > details > summary").evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().right;
        });
        expect((await box.boundingBox())!.x).toBeGreaterThan(words + 4);
      }
      expect(await p.camera.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await noProblems(p.camera, "both signs");
      await shot(p.camera, `signs-${name}`);
      await p.ctx.close();
    });

  test("every TV screen says it, also with two cameras", async ({ browser }) => {
    test.setTimeout(150_000);
    const p = await trainingPhone(browser, { playing: false });
    const board = await tv(p);
    const small = await tv(p, { width: 1024, height: 576 });
    const line = (page: Page) => page.getByTestId("device-pictures");
    await expect(board.getByRole("heading", { name: "Scan to join" })).toBeVisible();
    await expect(line(board)).toHaveCount(0);
    await p.go();
    await expect(line(board)).toHaveText("Camera saves pictures");
    await expect(line(board).locator("svg")).toBeVisible();
    // In the list too, where people look when they come in. Only at the camera.
    await expect(board.getByText("Saves pictures of the board. You can get in them.")).toHaveCount(1);
    await noProblems(board, "lobby");
    await shot(board, "tv-lobby-1280");
    await board.getByRole("button", { name: "or set one up here" }).click();
    await expect(line(board)).toBeVisible();
    await shot(board, "tv-setup-1280");

    // Two players, two legs, a second camera that saves nothing, and a phone on which people can tap.
    const second = await p.ctx.browser()!.newContext({ permissions: ["camera"] });
    const other = await second.newPage();
    await other.goto(`${TRAINING_URL}/r/${p.room}/camera`);
    await other.evaluate(async (room) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera" }));
      ws.send(JSON.stringify({ type: "camera.status", status: "watching", view: "second" }));
    }, p.room);
    await p.remote({
      type: "game.start",
      config: { kind: "x01", players: ["Maximiliaan van der Berg", "Bob"], startScore: 101, legs: 2 },
    });
    for (const page of [board, small]) {
      await expect(camera(page)).toHaveText("1 of 2 cameras saves pictures");
      await expect(camera(page).locator("svg")).toBeVisible();
      await expect(camera(page).locator(".dot")).toHaveCount(0);
      // All of it is on the screen, and nothing goes past the edge.
      expect(await camera(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const { x, width } = (await page.locator(".tv-bar > .row > :last-child").boundingBox())!;
      expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    await shot(small, "tv-two-cameras-1024");
    await second.close();
    await expect(camera(board)).toHaveText("Camera saves pictures");
    const winLeg = async () => {
      for (const segment of ["T20", "S1", "D20"]) await p.remote({ type: "throw", dart: { segment } });
    };
    await winLeg();
    await expect(board.getByText(/wins leg 1/i).first()).toBeVisible();
    await expect(camera(board)).toHaveText("Camera saves pictures");
    await shot(board, "tv-leg-1280");
    // The other player starts the second leg, and throws nothing.
    for (let i = 0; i < 2; i++) await p.remote({ type: "takeout" });
    await winLeg();
    await expect(board.getByRole("button", { name: "Rematch" })).toBeVisible();
    await expect(camera(board)).toHaveText("Camera saves pictures");
    await shot(board, "tv-match-1280");
    await p.ctx.close();
  });
});
