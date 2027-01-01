/** A phone after an update with a new camera model: also one that tried another model, or that can't download the new one. */
import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { expect, test, type Page } from "@playwright/test";
import { fakeModel } from "./fake-model";
import { trainingPhone } from "./training-phone";
import { asOwner, trainingServer, TRAINING_URL } from "./training-server";

/** The one before this, or after it when model.json was put back. */
const BEFORE = `knurl-darts-${manifest.version === "0.4.0" ? "0.5.0" : "0.4.0"}.onnx`;
const TRIAL = "knurl-darts-0.0.59.onnx";
const PLAYS = { type: "game.start", config: { kind: "x01", players: ["Annemarie"], startScore: 501 } };
const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true }));

test.use({ actionTimeout: 10_000 });
let server: Awaited<ReturnType<typeof trainingServer>>;
test.beforeEach(async () => {
  server = await trainingServer();
});
test.afterEach(() => server.stop());

/** What the page keeps on the phone. */
const stored = (page: Page) =>
  page.evaluate(async () =>
    (await (await caches.open("knurl-models")).keys())
      .map((r) => r.url.split("/").pop()!)
      .filter((file) => file.startsWith("knurl-darts"))
      .sort(),
  );
/** Which models the camera logs on the server say that counted. */
async function loggedModels() {
  const { evenings } = (await (await asOwner("GET")).json()) as { evenings: { id: string }[] };
  if (!evenings[0]) return [];
  const file = await (await asOwner("GET", `/evenings/${evenings[0].id}/file`)).arrayBuffer();
  const starts = Buffer.from(file)
    .toString("utf8")
    .matchAll(/\{"t":\d+,"type":"start"[^\n]*\}\n/g);
  return [...starts].map(([l]) => (JSON.parse(l) as { model: string }).model);
}

/** A phone that saves pictures and its log, and has these models from before the update. */
async function phone(browser: Parameters<typeof trainingPhone>[0], has: string[]) {
  const p = await trainingPhone(browser, { playing: false, logs: true });
  const downloads: string[] = [];
  let isThere = true;
  await p.ctx.route(`**/models/${manifest.file}`, (route) => {
    if (route.request().method() === "GET") downloads.push(manifest.file);
    return isThere
      ? route.fulfill({ status: 200, contentType: "application/octet-stream", body })
      : route.abort("connectionfailed");
  });
  await p.helper.evaluate(
    async ([files, bytes]) => {
      const model = new Uint8Array(bytes);
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", model)), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      for (const file of files)
        await (
          await caches.open("knurl-models")
        ).put(`/models/${file}`, new Response(model, { headers: { "x-knurl-sha256": sum } }));
    },
    [has, [...body]] as const,
  );
  const play = async () => {
    await p.remote(PLAYS);
    await expect(p.camera.getByTestId("saving-pictures")).toHaveText("Saving pictures");
    // The camera saves a picture when a person changes the score.
    const before = p.sent.length;
    await expect
      .poll(
        async () => {
          await p.remote({ type: "throw", dart: { segment: "T20" } });
          return p.sent.length;
        },
        { timeout: 20_000, intervals: [1500] },
      )
      .toBeGreaterThan(before);
    await p.remote({ type: "game.abandon" });
  };
  return { ...p, downloads, play, reaches: (on: boolean) => void (isThere = on) };
}

test("a phone that tried another model gets the new one by itself, without a word, and keeps no other", async ({
  browser,
}) => {
  const p = await phone(browser, [BEFORE, TRIAL]);
  await p.helper.evaluate(() =>
    localStorage.setItem("knurl.modelTrial", JSON.stringify({ until: Date.now() + 6 * 24 * 3_600_000 })),
  );
  await p.go();
  expect(p.downloads).toEqual([manifest.file]);
  await expect.poll(() => stored(p.camera)).toEqual([manifest.file]);
  expect(await p.camera.evaluate(() => localStorage.getItem("knurl.modelTrial"))).toBeNull();
  await p.camera.getByText("Camera settings", { exact: true }).click();
  await expect(p.camera.getByText(/new camera model/)).toHaveCount(0);
  await p.play();
  expect(p.sent.map(({ info }) => info.model)).toEqual(p.sent.map(() => manifest.file));
  await expect.poll(loggedModels, { timeout: 15_000 }).toEqual([manifest.file]);

  // Also the link from then says nothing about a model any more, on a phone that isn't on yet.
  const { token } = (await (await asOwner("POST", "/link", { tries: true })).json()) as { token: string };
  await p.camera.evaluate(() => localStorage.removeItem("knurl.training"));
  await p.ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => real(query.includes("hover: hover") ? "not all" : query);
  });
  await p.camera.goto(`${TRAINING_URL}/training/phone#${token}.trial`);
  await expect(p.camera.getByRole("button", { name: "Yes, turn it on" })).toBeVisible();
  await expect(p.camera.getByText(/new camera model/)).toHaveCount(0);
  await p.ctx.close();
});

test("a phone that can't download the new model goes on with the one before, until it can", async ({ browser }) => {
  const p = await phone(browser, [BEFORE]);
  p.reaches(false);
  await p.go();
  expect(await stored(p.camera)).toEqual([BEFORE]);
  await p.play();
  expect(p.sent.map(({ info }) => info.model)).toEqual(p.sent.map(() => BEFORE));
  await expect.poll(loggedModels, { timeout: 15_000 }).toEqual([BEFORE]);

  p.reaches(true);
  p.downloads.length = 0;
  await p.go(true);
  expect(p.downloads).toEqual([manifest.file]);
  await expect.poll(() => stored(p.camera)).toEqual([manifest.file]);
  await p.go(true);
  expect(p.downloads).toEqual([manifest.file]);
  await p.ctx.close();
});
