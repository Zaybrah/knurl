/** ONNX Runtime itself breaks during a game: the page loads it anew once, and nobody has to do anything. SHOTS=<folder> */
import { expect, test, type BrowserContext } from "@playwright/test";
import { phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

/** Every run of the model fails, or never ends, once the page says so: first in the one, and then in the one after it. */
async function breakable(ctx: BrowserContext) {
  const loads: string[] = [];
  await ctx.route(/\/ort\.webgpu\.bundle\.min\.mjs/, async (route) => {
    const { search } = new URL(route.request().url());
    if (search.startsWith("?real")) return route.continue();
    loads.push(search);
    const real = JSON.stringify(`./ort.webgpu.bundle.min.mjs?real${loads.length}`);
    await route.fulfill({
      contentType: "text/javascript",
      body: `import { InferenceSession } from ${real};
        export * from ${real};
        const { prototype } = InferenceSession, { run } = prototype;
        prototype.run = function (...a) {
          const how = window.breaks?.[${loads.length - 1}];
          if (how === "hangs") return new Promise(() => {});
          // As it really is: the run after one that failed never comes back.
          if (this.constructor.failed) for (;;);
          if (how) this.constructor.failed = true;
          return how ? Promise.reject(new Error("memory access out of bounds")) : run.apply(this, a);
        };`,
    });
  });
  return loads;
}

for (const how of ["fails", "hangs"] as const)
  test(`goes on counting by itself when every look ${how}, once`, async ({ browser }) => {
    test.setTimeout(180_000);
    let loads: string[] = [];
    const p = await phone(browser, {
      ...{ chose: "model", dart: false, viewport: SIZES["320x568"] },
      before: async (ctx) => void (loads = await breakable(ctx)),
    });
    const breaks = (...all: (string | null)[]) =>
      p.camera.evaluate((b) => void Object.assign(window, { breaks: b }), all);
    const state = p.tv.locator(".tv-state");
    await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
    await p.start();
    await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
    await p.camera.waitForTimeout(1500);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");
    const reported = p.camera.waitForRequest(
      (r) => r.url().endsWith("/api/client-errors") && r.postData()!.includes("loaded anew"),
      { timeout: 60_000 },
    );
    await breaks(how);
    await reported;
    await expect(p.status).toHaveText("Counting darts", { timeout: 60_000 });
    expect(loads).toEqual(["", "?anew"]);
    // The dart that is still there doesn't count again, and coming out it ends the turn.
    await p.camera.waitForTimeout(3000);
    await expect(p.tv.getByTestId("score-0")).toHaveText("451");
    await expect(state).toHaveText("Dart 2 of 3");
    await putDart(p.camera, false);
    await expect(state).toHaveText("Dart 1 of 3", { timeout: 15_000 });
    await p.camera.waitForTimeout(5000);
    await putDart(p.camera, true);
    await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 15_000 });

    // Not again and again.
    if (how === "hangs") return p.ctx.close();
    await breaks(how, how);
    await expect(p.status).toHaveText("Detector error", { timeout: 15_000 });
    if (process.env.SHOTS) await p.camera.screenshot({ path: `${process.env.SHOTS}/breaks-again-320.png` });
    await p.camera.waitForTimeout(8000);
    await expect(p.status).toHaveText("Detector error");
    expect(loads).toHaveLength(2);
    // Tapping still works.
    await p.camera.getByRole("button", { name: "Miss", exact: true }).click();
    await expect(state).toHaveText("Dart 3 of 3");
    await p.ctx.close();
  });
