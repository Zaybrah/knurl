import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { WebSocketServer, type WebSocket } from "ws";
import { apiRoom, expectOpen } from "./helpers";

const bridgeScript = fileURLToPath(new URL("../../../examples/opendartboard-bridge/bridge.mjs", import.meta.url));

/** Stands in for an OpenDartboard station: its /scores WebSocket, sending messages in its documented format. */
async function fakeOpenDartboard() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/scores" });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const clients = new Set<WebSocket>();
  let connections = 0;
  server.on("connection", (ws) => {
    connections++;
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
  });
  const { port } = server.address() as { port: number };
  return {
    url: `ws://127.0.0.1:${port}/scores`,
    connections: () => connections,
    /** What OpenDartboard sends for a dart (or "END" when the board is clear again). */
    score: (score: string) => {
      const m = {
        score,
        position: { x: 150, y: 200 },
        confidence: 0.93,
        camera: 1,
        processing_time: 15,
        timestamp: Date.now(),
      };
      for (const c of clients) c.send(JSON.stringify(m));
    },
    raw: (text: string) => clients.forEach((c) => c.send(text)),
    drop: () => clients.forEach((c) => c.terminate()),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("the OpenDartboard bridge scores a station's darts in a Knurl room", async ({ browser, baseURL }) => {
  const odb = await fakeOpenDartboard();
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  const phoneCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const remote = await phoneCtx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(tv.getByTestId("score-0")).toHaveText("301");

  const out: string[] = [];
  const bridge = spawn(
    process.execPath,
    [bridgeScript, "--opendartboard", odb.url, "--knurl", baseURL!, "--room", code],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  bridge.stdout.on("data", (d: Buffer) => out.push(d.toString()));
  bridge.stderr.on("data", (d: Buffer) => out.push(d.toString()));
  const logged = (text: string) => expect.poll(() => out.join(""), { message: `bridge log: ${text}` }).toContain(text);
  try {
    await expect(tv.getByTestId("device-camera")).toHaveText("Camera: OpenDartboard");
    await expect.poll(odb.connections).toBe(1);

    // A clear board before any dart (as on start) is not a takeout: Ann is still up, with no darts.
    odb.score("END");
    await logged("this visit has no darts: no takeout sent");
    await expect(tv.getByTestId("current-player")).toHaveText("Ann");

    // T20, the outer bull (25) and the inner bull (50): 301 - 135.
    odb.score("T20");
    odb.score("OUTER");
    odb.score("BULL");
    await expect(tv.getByTestId("score-0")).toHaveText("166");
    odb.score("END");
    await expect(tv.getByTestId("current-player")).toHaveText("Bob");

    // Bob's dart, then someone presses Next on the phone before the darts come out. The clear board that
    // follows is Ann's visit with no darts: no takeout, so Ann isn't passed by.
    odb.score("S1");
    await expect(tv.getByTestId("score-1")).toHaveText("300");
    await remote.getByRole("button", { name: "Next player" }).click();
    await expect(tv.getByTestId("current-player")).toHaveText("Ann");
    odb.score("END");
    await logged("board clear, but this visit has no darts");
    await expect(tv.getByTestId("current-player")).toHaveText("Ann");

    // Messages it can't use are logged and ignored.
    odb.raw("not json");
    odb.score("Z99");
    await logged('unknown score "Z99"');

    // The station restarts: the bridge connects again and carries on.
    odb.drop();
    await expect.poll(odb.connections, { timeout: 10_000 }).toBe(2);
    odb.score("D20");
    await expect(tv.getByTestId("score-0")).toHaveText("126");
  } finally {
    bridge.kill();
    await odb.close();
    await Promise.all([tvCtx.close(), phoneCtx.close()]);
  }
  expect(out.join("")).toContain(`knurl: Joined room ${code} as camera`);
});
