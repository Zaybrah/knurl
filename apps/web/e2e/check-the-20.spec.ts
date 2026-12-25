/** The camera isn't sure which number is the 20, so it doesn't count and people are asked. SHOTS=<folder> */
import { expect, test, type Browser } from "@playwright/test";
import { noProblems, phone, SIZES } from "./camera-phone";
import { putDart } from "./drawn-dart";

const INSTRUCTION = /^Put the phone straight, with the 20 at the top of the picture\./;

/** A phone of 320 x 568, on which the check doesn't agree (see drawn-dart.ts). */
async function start(browser: Browser) {
  const p = await phone(browser, { chose: "model", dart: false, viewport: SIZES["320x568"] });
  await expect(p.status).toHaveText("Board found", { timeout: 30_000 });
  await p.ctx.addInitScript(() =>
    Object.assign(window, { doubtsTwenty: sessionStorage.getItem("e2e.doubts") === "yes" }),
  );
  /** From now on, or from the next time the page loads. */
  const doubts = (on: boolean) =>
    p.camera.evaluate((d) => {
      sessionStorage.setItem("e2e.doubts", d ? "yes" : "no");
      Object.assign(window, { doubtsTwenty: d });
    }, on);
  const reload = async () => {
    await doubts(true);
    await p.camera.reload();
    await expect(p.status).toHaveText("Check the 20", { timeout: 30_000 });
  };
  const shot = async (name: string) => {
    if (process.env.SHOTS)
      await p.camera.screenshot({ path: `${process.env.SHOTS}/the-20-${name}.png`, fullPage: true });
  };
  return {
    ...{ ...p, doubts, reload, shot },
    yes: p.camera.getByRole("button", { name: "Yes, this is the 20" }),
    block: p.camera.getByTestId("is-this-the-20"),
    summary: p.camera.locator("[data-testid=camera-settings] > summary"),
    instruction: p.camera.getByText(INSTRUCTION),
  };
}

test("without a game it asks to put the phone straight, and goes on by itself or after an answer", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const p = await start(browser);
  await p.reload();
  await expect(p.counts).toHaveText("The camera isn't counting yet: it isn't sure where the 20 is.");
  await expect(p.instruction).toBeVisible();
  await expect(p.yes).toBeVisible();
  await expect(p.camera.getByText("Experimental: check every turn.")).toHaveCount(0);
  await expect(p.tv.getByText("Not counting yet. Check the phone.")).toBeVisible();
  // The enlarged part is live, as wide as the page, and shows the board's edge: black, with the wall above it.
  const part = p.block.getByRole("img", { name: "The part of the board that the camera takes for the 20" });
  expect(await part.boundingBox()).toMatchObject({ width: 288, height: 120 });
  const colours = () =>
    part.locator("canvas").evaluate((c: HTMLCanvasElement) =>
      [0.1, 0.9].map((y) => [
        ...c
          .getContext("2d")!
          .getImageData(c.width / 2, c.height * y, 1, 1)
          .data.slice(0, 3),
      ]),
    );
  await expect.poll(async () => Math.max(...(await colours())[1]!)).toBeLessThan(200);
  expect(await colours()).not.toContainEqual([0, 0, 0, 0]);
  await noProblems(p.camera, "asks without a game");
  await p.shot("aiming-320");

  // Straight again: nobody has to press anything.
  await p.doubts(false);
  await expect(p.status).toHaveText("Board found", { timeout: 8000 });
  await expect(p.block).toHaveCount(0);
  await expect(p.tv.getByText("Counts darts once a game starts")).toBeVisible();

  // What someone says goes before what the check finds.
  await p.reload();
  await p.yes.click();
  await expect(p.status).toHaveText("Board found");
  await p.camera.waitForTimeout(4000);
  await expect(p.status).toHaveText("Board found");
  await p.ctx.close();
});

test("during a game no dart counts until someone says that it is the 20, and then each counts once", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const p = await start(browser);
  await p.start();
  await expect(p.status).toHaveText("Counting darts", { timeout: 15_000 });
  await p.reload();
  await expect(p.line).toHaveText("Put the phone straight. Tap until then.");
  await expect(p.summary).toHaveText("Check the 20");
  await expect(p.block).toBeHidden();
  await p.shot("game-320");
  // Not at once: someone may be putting it straight.
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Camera");
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Check the camera phone", { timeout: 15_000 });

  await putDart(p.camera, true);
  await p.camera.waitForTimeout(2500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  // Someone taps it in, and says that the 20 is right. The dart in the board doesn't count a second time.
  await p.camera.getByRole("button", { name: "Miss" }).click();
  await p.summary.click();
  await expect(p.instruction).toBeVisible();
  await noProblems(p.camera, "asks during a game");
  await p.shot("game-open-320");
  await p.yes.click();
  await expect(p.block).toHaveCount(0);
  await expect(p.summary).toHaveText("Camera settings");
  await expect(p.camera.getByTestId("camera-settings")).not.toHaveAttribute("open", /.*/);
  await expect(p.status).toHaveText("Tap this turn", { timeout: 8000 });
  await expect(p.status).toBeInViewport();
  await p.camera.waitForTimeout(1500);
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await expect(p.tv.getByTestId("device-camera")).toHaveText("Camera");
  // The darts come out, which ends the turn, and the next player's dart counts.
  await putDart(p.camera, false);
  await expect(p.status).toHaveText("Counting darts", { timeout: 10_000 });
  await p.camera.waitForTimeout(1000);
  await putDart(p.camera, true);
  await expect(p.tv.getByTestId("score-1")).toHaveText("451", { timeout: 10_000 });
  await expect(p.tv.getByTestId("score-0")).toHaveText("501");
  await p.ctx.close();
});
