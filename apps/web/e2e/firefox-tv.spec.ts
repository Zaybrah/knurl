/**
 * The camera on a TV that runs Firefox, which counts the pictures of a live video in another way. The phone is Chromium.
 * Needs Playwright's Firefox: `playwright install firefox`. SHOTS=<folder>
 */
import { expect, firefox, test } from "@playwright/test";
import { phone } from "./camera-phone";

test("a TV with Firefox shows the camera, and never an old picture", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const p = await phone(browser, { chose: "model", dart: false });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.camera.getByText("Camera settings").click();
  await p.camera.getByRole("switch", { name: "Show on the TV" }).click();
  const line = p.camera.getByTestId("on-tv-line");
  await p.start();
  await p.tv.close();

  const fox = await firefox.launch();
  try {
    const tv = await fox.newPage({ baseURL: baseURL!, viewport: { width: 1280, height: 720 } });
    await tv.goto(`/r/${p.code}/scoreboard`);
    const view = tv.getByTestId("tv-camera");
    const shows = (what: string) => expect(view).toHaveAttribute("data-shows", what, { timeout: 25_000 });
    await shows("picture");
    await expect(line).toHaveText("On the TV now.");
    // It stays, and it is the board: black in the middle, then the light part.
    await tv.waitForTimeout(5000);
    await shows("picture");
    const [middle, ring] = await view.locator("video").evaluate((video: HTMLVideoElement) => {
      const c = Object.assign(document.createElement("canvas"), { width: 100, height: 100 }).getContext("2d")!;
      c.drawImage(video, 0, 0, 100, 100);
      return [50, 15].map((y) => [...c.getImageData(50, y, 1, 1).data.slice(0, 3)]);
    });
    expect(Math.max(...middle!), `the bull: ${String(middle)}`).toBeLessThan(60);
    expect(Math.min(...ring!), `the light part: ${String(ring)}`).toBeGreaterThan(150);
    if (process.env.SHOTS) await tv.screenshot({ path: `${process.env.SHOTS}/firefox-tv.png` });

    // The phone is gone without a word: the picture stands still for two seconds at most.
    await p.camera.evaluate(() => {
      const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "drawImage")!.value as (
        ...args: unknown[]
      ) => void;
      const page = Object.assign(window as unknown as { still: boolean }, { still: true });
      CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
        if (this.canvas.width !== 720 || !page.still) draw.apply(this, args);
      };
    });
    await expect(view).toHaveText("Camera picture lost. Trying again…", { timeout: 5000 });
    await p.camera.evaluate(() => Object.assign(window, { still: false }));
    await shows("picture");

    // The phone's camera stands still, as during a phone call.
    await p.freeze(true);
    await expect(view).toHaveText("Camera paused", { timeout: 15_000 });
    await p.freeze(false);
    await shows("picture");
  } finally {
    await fox.close();
  }
  await p.ctx.close();
});
