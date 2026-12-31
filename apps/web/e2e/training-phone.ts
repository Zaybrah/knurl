import manifest from "@knurl/detector-onnx/model.json" with { type: "json" };
import { unpackPicture, type TrainingPicture } from "@knurl/protocol/training";
import { expect, type Browser, type Page } from "@playwright/test";
import { SEES_BOARD } from "./helpers";
import { dartsInScene } from "./drawn-dart";
import { fakeModel } from "./fake-model";
import { addPhone, asOwner, playedRoom, TRAINING_URL } from "./training-server";

export const PICTURES = "**/api/training/pictures";
/** As large as the stand-in model finds the board in a frame of 1920 x 1080, with the bull in its middle. */
const RING = { outer: 407, inner: 383 };

async function emptyRoom(page: Page): Promise<string> {
  await page.goto(`${TRAINING_URL}/privacy`);
  return ((await (await page.request.post(`${TRAINING_URL}/api/rooms`)).json()) as { code: string }).code;
}

/**
 * A phone that scores with the model, with a drawn board for a camera, in a room where a game goes on. Then it makes a picture
 * of the empty board, and then of a dart in the bull.
 */
export async function trainingPhone(
  browser: Browser,
  {
    saving = true,
    playing = true,
    visitor = false,
    viewport = { width: 390, height: 844 },
    logs,
  }: {
    saving?: boolean;
    playing?: boolean;
    /** Of somebody who was never here: nobody turned it on. */
    visitor?: boolean;
    viewport?: { width: number; height: number };
    /** Whether its camera log goes along. Not given: it was turned on before that, and nobody answered yet. */
    logs?: boolean;
  } = {},
) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    permissions: ["camera"],
    serviceWorkers: "block",
  });
  const body = Buffer.from(fakeModel({ dart: "drawn", blinded: true }));
  await ctx.route(`**/models/${manifest.file}`, (route) =>
    route.fulfill({ status: 200, contentType: "application/octet-stream", body }),
  );
  const helper = await ctx.newPage();
  const at = playing ? await playedRoom(helper) : { room: await emptyRoom(helper), game: "" };
  const phone = visitor ? null : await addPhone();
  await helper.evaluate(
    ([key, on]) => {
      localStorage.setItem("knurl.cameraSource", "model");
      if (key) localStorage.setItem("knurl.training", JSON.stringify({ ...key, ...on }));
    },
    [phone, { saving, ...(logs !== undefined && { logs }) }] as const,
  );
  // Long enough for a picture of the empty board first.
  await dartsInScene(ctx, playing, 1500);
  await ctx.addInitScript(({ outer, inner }) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1920, 1080];
    const c = canvas.getContext("2d")!;
    const page = Object.assign(window as unknown as { seesDart: () => boolean }, { away: false });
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
        disc(20, page.seesDart() ? "#fff" : "#111");
        // The light on it trembles a little, too.
        disc(500, `rgb(0 0 0 / ${0.04 * Math.random()})`);
      }
      // A live camera is never perfectly still, and never gives the same picture twice.
      c.fillStyle = `rgb(90 ${70 + Math.floor(Math.random() * 20)} 60)`;
      c.fillRect(500 + 200 * Math.random(), 40 + 20 * Math.random(), 40, 40);
    };
    draw();
    setInterval(draw, 100);
    // A real camera takes longer to start than the page takes to show its switch.
    navigator.mediaDevices.getUserMedia = async () => {
      for (let i = 0; i < 20 && !document.querySelector("[data-testid=training-panel]"); i++)
        await new Promise((r) => setTimeout(r, 50));
      return canvas.captureStream(10);
    };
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
  /** Opens the camera page, or loads it again. */
  const go = async (again = false) => {
    if (again) await camera.reload();
    else await camera.goto(`${TRAINING_URL}/r/${at.room}/camera`);
    await expect(camera.getByTestId("detector-status")).toHaveText(SEES_BOARD, { timeout: 30_000 });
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
  return {
    ctx,
    camera,
    helper,
    sent,
    remote,
    go,
    stored,
    away,
    darts,
    ...at,
    ...(phone ?? { id: 0, key: "", deletes: 0 }),
  };
}
