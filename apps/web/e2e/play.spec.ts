import net from "node:net";
import { PROTOCOL_VERSION, playerId } from "@knurl/protocol";
import { parseSegment, segmentCenter } from "@knurl/rules";
import { expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { apiRoom, createRoomInUi, expectOpen } from "./helpers";

const slow = process.env.RECORD ? 350 : 0;
const shotsDir = process.env.SHOTS;

/** Saves a screenshot when SHOTS names a directory (used for reports, not assertions). */
async function shot(page: Page, name: string) {
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/${name}.png`, fullPage: true });
}

// E2E_LATENCY_MS delays every message from the server, to run the suite as on a slow network.
const latency = Number(process.env.E2E_LATENCY_MS ?? 0);

async function newContext(browser: Browser, options: BrowserContextOptions = {}) {
  const ctx = await browser.newContext(options);
  if (latency > 0) {
    await ctx.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => void setTimeout(() => ws.send(m), latency));
    });
  }
  return ctx;
}

/** Presses Next player and waits until the board takes taps again. */
async function pressNext(page: Page) {
  await page.getByRole("button", { name: "Next player" }).click();
  await expect(page.locator(".remote-board")).toHaveAttribute("aria-disabled", "false");
}

/** The n-th dart slot (0-based) of the current visit. */
const slot = (page: Page, i: number) =>
  page.getByRole("group", { name: "This visit", exact: true }).getByRole("button").nth(i);

/** Taps the remote's board in the middle of a segment, like a player would. */
async function tap(page: Page, segment: string) {
  if (segment === "MISS") {
    await page.getByRole("button", { name: "Miss", exact: true }).click();
  } else {
    const board = page.locator("svg.k-board");
    await board.scrollIntoViewIfNeeded();
    const { x, y } = segmentCenter(parseSegment(segment));
    const point = await board.evaluate(
      (svg, [bx, by]) => {
        const m = (svg as unknown as SVGGraphicsElement).getScreenCTM()!;
        return { x: m.a * bx! + m.c * by! + m.e, y: m.b * bx! + m.d * by! + m.f };
      },
      [x, y],
    );
    await page.mouse.click(point.x, point.y);
  }
  if (slow) await page.waitForTimeout(slow);
}

test("plays a full 501 leg with a scoreboard and a remote", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 640, height: 800 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 800 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();

  // The TV creates a room and shows its QR code and room code.
  await createRoomInUi(scoreboard);
  await expect(scoreboard).toHaveURL(/\/r\/[A-Z0-9]{6}\/scoreboard$/);
  const code = (await scoreboard.getByTestId("room-code").first().textContent())!;
  await expect(scoreboard.locator(".k-qr svg")).toBeVisible();

  // The phone opens the join link (what the QR code encodes) and becomes the remote.
  await remote.goto(`/r/${code}`);
  await remote.getByRole("link", { name: /Remote/ }).click();
  await expectOpen(remote);

  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(scoreboard.getByTestId("score-0")).toHaveText("501");
  await expect(scoreboard.getByTestId("current-player")).toContainText("Ann");

  const next = () => pressNext(remote);

  // Turn 1, Ann: 180.
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("321");
  await next();
  await expect(scoreboard.getByTestId("current-player")).toContainText("Bob");

  // Turn 2, Bob: S20, a wrong S1 fixed with a two-tap correction to S5, then S5.
  await tap(remote, "S20");
  await tap(remote, "S1");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^S1 /);
  await slot(remote, 1).click();
  await shot(remote, "remote-correcting");
  await shot(scoreboard, "scoreboard-mid-game");
  await tap(remote, "S5");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^S5 /);
  // Just after a correction a tap can be the second half of a double tap, and does nothing.
  await remote.waitForTimeout(800);
  await tap(remote, "S5");
  await expect(scoreboard.getByTestId("score-1")).toHaveText("471");
  await next();

  // Turn 3, Ann: 180 again.
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("141");
  await expect(scoreboard.getByTestId("checkout")).toHaveCount(0);
  await next();

  // Turn 4, Bob: a T20 undone, then S1 and a miss; Next fills the third dart.
  await tap(remote, "T20");
  await expect(scoreboard.getByTestId("score-1")).toHaveText("411");
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(scoreboard.getByTestId("score-1")).toHaveText("471");
  await tap(remote, "S1");
  await tap(remote, "MISS");
  await next();
  await expect(scoreboard.getByTestId("score-1")).toHaveText("470");

  // Turn 5, Ann: T20, T19, D12 for a nine-dart leg, with the checkout shown along the way.
  await expect(scoreboard.getByTestId("checkout")).toHaveText("T20 T19 D12");
  await tap(remote, "T20");
  await tap(remote, "T19");
  await expect(scoreboard.getByTestId("checkout")).toHaveText("D12");
  await tap(remote, "D12");

  await expect(scoreboard.getByTestId("winner")).toHaveText("Ann wins");
  await expect(remote.getByTestId("winner")).toHaveText("Ann wins");
  await expect(scoreboard.getByTestId("avg-0")).toHaveText("167.0");
  await expect(scoreboard.getByTestId("checkout-0")).toHaveText("100% 1/1");
  await expect(scoreboard.locator(".k-board__heat circle")).not.toHaveCount(0);
  await shot(scoreboard, "scoreboard-finished");
  await shot(remote, "remote-finished");
  if (slow) await scoreboard.waitForTimeout(2000);

  await scoreboardContext.close();
  await remoteContext.close();
});

test("plays a Cricket game with marks on the scoreboard", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 640, height: 800 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 800 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  await createRoomInUi(scoreboard);
  const code = (await scoreboard.getByTestId("room-code").first().textContent())!;
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "Cricket" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(scoreboard.getByTestId("score-0")).toHaveText("0");

  const next = () => pressNext(remote);
  const turn = async (darts: string[]) => {
    for (const s of darts) await tap(remote, s);
    await next();
  };
  await tap(remote, "S20");
  await expect(scoreboard.getByTestId("marks-0-20")).toHaveText("/");
  await tap(remote, "D20");
  await expect(scoreboard.getByTestId("marks-0-20")).toHaveText("Ⓧ");
  await tap(remote, "T20"); // closed and Bob is open: 60 points
  await expect(scoreboard.getByTestId("score-0")).toHaveText("60");
  await next();
  await turn(["S19", "MISS", "MISS"]);
  await expect(scoreboard.getByTestId("marks-1-19")).toHaveText("/");
  await turn(["T19", "T18", "T17"]);
  await turn(["MISS", "MISS", "MISS"]);
  await turn(["T16", "T15", "DB"]);
  await expect(scoreboard.getByTestId("marks-0-25")).toHaveText("X");
  await turn(["MISS", "MISS", "MISS"]);
  await tap(remote, "SB");
  await expect(scoreboard.getByTestId("winner")).toHaveText("Ann wins");
  await scoreboardContext.close();
  await remoteContext.close();
});

test("a correction selection does not outlive its dart", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Remove player 2" }).click();
  await remote.getByRole("button", { name: "Start game" }).click();
  await tap(remote, "S20");
  await tap(remote, "S5");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^S5 /);
  // Select dart 2 for correction, and somebody else undoes it: the selection must go with it.
  await slot(remote, 1).click();
  await expect(remote.getByTestId("remote-hint")).toContainText("What was dart 2?");
  const other = await ctx.newPage();
  await other.goto(`/r/${code}/remote`);
  await expectOpen(other);
  await other.getByRole("button", { name: "Undo" }).click();
  await expect(slot(remote, 1)).toHaveAccessibleName("Dart 2, next to throw");
  // The undo toast takes the hint's place, so nothing covers the board.
  await expect(other.getByRole("status").filter({ hasText: "Removed S5" })).toBeVisible();
  await expect(remote.getByRole("button", { name: "Undo" })).toBeVisible();
  // The next tap is a new throw, not a failed correction.
  await tap(remote, "T20");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^T20 /);
  await expect(remote.getByTestId("remote-player")).toContainText("421");
  await expect(remote.getByTestId("remote-hint")).toHaveText("Tap where the dart landed");
  await expect(remote.getByRole("alert")).toHaveCount(0);
  // The keyboard alternative to the board: "25" is the single bull.
  await remote.getByText("Type a dart").click();
  await remote.getByLabel("Type a dart").fill("25");
  await remote.getByRole("button", { name: "Enter" }).click();
  await expect(slot(remote, 2)).toHaveAccessibleName(/^SB /);
  await expect(remote.getByTestId("remote-player")).toContainText("396");
  await ctx.close();
});

test("an invalid room code and a full room show a final screen", async ({ browser }) => {
  const ctx = await newContext(browser);
  const page = await ctx.newPage();
  await page.goto("/r/AB/remote");
  await expect(page.getByTestId("room-unavailable")).toHaveAttribute("data-reason", "no-room");

  const code = await apiRoom(page);
  await page.goto(`/r/${code}/scoreboard`);
  // The scoreboard is one member; fill the other 15 places with raw protocol clients.
  await page.evaluate(
    async ({ room, protocol }) => {
      const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
      const keep = ((window as unknown as { keep: WebSocket[] }).keep = [] as WebSocket[]);
      await Promise.all(
        Array.from(
          { length: 15 },
          () =>
            new Promise<void>((resolve) => {
              const ws = new WebSocket(url);
              keep.push(ws);
              ws.onopen = () => ws.send(JSON.stringify({ type: "hello", protocol, room, role: "scoreboard" }));
              ws.onmessage = (e) => {
                if ((JSON.parse(e.data as string) as { type: string }).type === "welcome") resolve();
              };
            }),
        ),
      );
    },
    { room: code, protocol: PROTOCOL_VERSION },
  );
  const phone = await ctx.newPage();
  await phone.goto(`/r/${code}/remote`);
  await expect(phone.getByTestId("room-unavailable")).toHaveAttribute("data-reason", "room-full");
  await expect(phone.getByRole("heading")).toHaveText(`Room ${code} is full`);
  await ctx.close();
});

test("the camera role scores through the manual detector", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 640, height: 800 } });
  const cameraContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const camera = await cameraContext.newPage();
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await scoreboard.getByRole("button", { name: "or set one up here" }).click();
  await expect(scoreboard.getByRole("button", { name: "Start game" })).toBeEnabled();
  await scoreboard.getByLabel("Player 1 name").fill("Ann");
  await scoreboard.getByRole("button", { name: "Remove player 2" }).click();
  await scoreboard.getByRole("button", { name: "Start game" }).click();

  await camera.goto(`/r/${code}`);
  await camera.getByRole("link", { name: /Camera/ }).click();
  await expectOpen(camera);
  // No model file on this server.
  await expect(camera.getByRole("heading", { name: "The camera can't count on this server" })).toBeVisible();
  await expect(camera.getByTestId("camera-player")).toHaveText("Ann to throw");

  for (const s of ["T20", "S20", "MISS"]) await tap(camera, s);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("421");
  await shot(camera, "camera-manual");
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  await scoreboardContext.close();
  await cameraContext.close();
});

test("a camera's Darts out that crosses a remote's Next is refused, so no player is skipped", async ({ browser }) => {
  const remoteCtx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const cameraCtx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  // Holds the camera's takeout back, as on a slow link, until released.
  let hold = false;
  const held: (() => void)[] = [];
  await cameraCtx.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (hold && (JSON.parse(String(m)) as { type: string }).type === "takeout") held.push(() => server.send(m));
      else server.send(m);
    });
    server.onMessage((m) => ws.send(m));
  });
  const remote = await remoteCtx.newPage();
  const camera = await cameraCtx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  for (const s of ["T20", "T20", "T20"]) await tap(camera, s);
  await expect(remote.getByTestId("remote-player")).toContainText("321");

  // The camera's own state has the three darts too (its Darts out is made from it), not only the remote's.
  await expect(camera.getByRole("button", { name: "Darts out" })).toHaveClass(/k-btn--primary/);
  hold = true;
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect.poll(() => held.length).toBe(1);
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  held.forEach((send) => send());
  // The camera's takeout was made for Ann's visit: refused, and Bob is still up.
  await expect(camera.getByText("The game moved on before this was sent")).toBeVisible();
  await expect(camera.getByTestId("camera-player")).toHaveText("Bob to throw");
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await remoteCtx.close();
  await cameraCtx.close();
});
test("a connection whose handshake never completes is given up and tried again", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  // The page's first WebSocket hangs in CONNECTING forever, like a link that drops the handshake.
  await ctx.addInitScript(() => {
    const Real = window.WebSocket;
    let made = 0;
    class Hanging extends EventTarget {
      readyState = 0;
      bufferedAmount = 0;
      extensions = "";
      protocol = "";
      binaryType: BinaryType = "blob";
      onopen = null;
      onclose = null;
      onmessage = null;
      onerror = null;
      constructor(readonly url: string) {
        super();
      }
      send() {
        throw new Error("not open");
      }
      close() {
        this.readyState = 3;
      }
    }
    function Patched(url: string | URL, protocols?: string | string[]) {
      return made++ === 0 ? new Hanging(String(url)) : new Real(url, protocols);
    }
    Object.assign(Patched, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, prototype: Real.prototype });
    (window as unknown as { WebSocket: unknown }).WebSocket = Patched;
  });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  const started = Date.now();
  await page.goto(`/r/${code}/remote`);
  await expect(page.getByTestId("connection")).toHaveAttribute("data-status", "connecting");
  await expectOpen(page, 20_000);
  // Given up after 10 s, then the first retry half a second later.
  expect(Date.now() - started).toBeGreaterThan(9_000);
  await ctx.close();
});
for (const leg of ["request", "answer"] as const) {
  test(`a link whose handshake ${leg} always takes 12 s still connects, on a later attempt`, async ({
    browser,
    baseURL,
  }) => {
    const target = new URL(baseURL!);
    // The proxy speaks plain TCP to the server's port, which a TLS deployment (a reverse proxy routing by
    // host name) can't answer. These test the app's own timeouts, which the local run covers.
    test.skip(target.protocol === "https:", "needs plain HTTP to the server; the local run covers the timeouts");
    test.setTimeout(120_000);
    // Passes everything through, but holds each WebSocket handshake's request (on its way to the server) or
    // answer (on its way back) for 12 s.
    const sockets = new Set<net.Socket>();
    const proxy = net.createServer((client) => {
      sockets.add(client);
      client.on("error", () => {});
      client.once("data", (first) => {
        const upstream = net.connect(Number(target.port || 80), target.hostname);
        sockets.add(upstream);
        upstream.on("error", () => client.destroy());
        client.on("close", () => upstream.destroy());
        upstream.on("close", () => client.destroy());
        const handshake = /^upgrade:\s*websocket/im.test(first.toString("latin1"));
        const forward = () => {
          upstream.write(first);
          client.pipe(upstream);
        };
        if (!handshake) {
          forward();
          upstream.pipe(client);
        } else if (leg === "request") {
          upstream.pipe(client);
          setTimeout(() => !client.destroyed && forward(), 12_000);
        } else {
          forward();
          const held: Buffer[] = [];
          let released = false;
          upstream.on("data", (d: Buffer) => (released ? client.write(d) : held.push(d)));
          setTimeout(() => {
            released = true;
            if (!client.destroyed) held.forEach((d) => client.write(d));
          }, 12_000);
        }
      });
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const port = (proxy.address() as net.AddressInfo).port;
    const ctx = await browser.newContext({
      baseURL: `http://127.0.0.1:${port}`,
      viewport: { width: 412, height: 900 },
    });
    try {
      const page = await ctx.newPage();
      const code = await apiRoom(page);
      const started = Date.now();
      await page.goto(`/r/${code}/remote`);
      // The first attempt is given up after 10 s; the second waits 20 s, long enough for this link. With a
      // slow answer, the server has to wait for the hello too: 30 s since the handshake.
      await expect(page.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting", { timeout: 15_000 });
      await expectOpen(page, 40_000);
      expect(Date.now() - started).toBeGreaterThan(20_000);
    } finally {
      await ctx.close();
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  });
}

test("Start game waits for the room connection instead of dropping the tap", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  // Hold the WebSocket back, as on a slow network: the page's messages wait in a queue.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const queue: (string | Buffer)[] = [];
    let server: typeof ws | null = null;
    ws.onMessage((m) => (server ? server.send(m) : queue.push(m)));
    void gate.then(() => {
      server = ws.connectToServer();
      server.onMessage((m) => ws.send(m));
      queue.forEach((m) => server!.send(m));
    });
  });
  await page.goto(`/r/${code}/remote`);
  const start = page.getByRole("button", { name: /Start game|Connecting/ });
  await expect(start).toBeDisabled();
  await expect(start).toContainText("Connecting");
  release();
  await expectOpen(page);
  await expect(page.getByRole("button", { name: "Start game" })).toBeEnabled();
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.getByTestId("remote-player")).toContainText("501");
  await ctx.close();
});

test("the TV's own setup form closes when a remote starts a game, and can be cancelled", async ({ browser }) => {
  const tvContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const phoneContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const tv = await tvContext.newPage();
  const phone = await phoneContext.newPage();
  const code = await apiRoom(tv);
  await tv.goto(`/r/${code}/scoreboard`);
  await tv.getByRole("button", { name: "or set one up here" }).click();
  await tv.getByRole("button", { name: "Cancel" }).click();
  await expect(tv.getByRole("button", { name: "Start game" })).toHaveCount(0);
  await tv.getByRole("button", { name: "or set one up here" }).click();
  await expect(tv.getByRole("button", { name: "Start game" })).toBeVisible();

  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByLabel("Player 1 name").fill("Ann");
  await phone.getByRole("button", { name: "Start game" }).click();
  // The TV shows the new game instead of keeping its form (whose Start would abandon it).
  await expect(tv.getByTestId("score-0")).toHaveText("501");
  await expect(tv.getByRole("button", { name: "Start game" })).toHaveCount(0);
  await tvContext.close();
  await phoneContext.close();
});

test("Put back only restores a dart into the turn it came from", async ({ browser }) => {
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const cameraContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await remoteContext.newPage();
  const camera = await cameraContext.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await tap(remote, "T20");
  await expect(slot(remote, 0)).toHaveAccessibleName(/^T20 /);
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(remote.getByRole("button", { name: "Put back" })).toBeVisible();
  // Put back works within the same turn...
  await remote.getByRole("button", { name: "Put back" }).click();
  await expect(slot(remote, 0)).toHaveAccessibleName(/^T20 /);
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(remote.getByRole("button", { name: "Put back" })).toBeVisible();
  // ...but not once another device has moved the game on.
  await camera.goto(`/r/${code}/camera`);
  await expectOpen(camera);
  await camera.getByRole("button", { name: "Darts out" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Player 2");
  await expect(remote.getByRole("button", { name: "Put back" })).toHaveCount(0);
  await remoteContext.close();
  await cameraContext.close();
});

test("names with a percent sign or a slash open their stats pages", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  for (const name of ["100%", "a/b"]) {
    // Player ids keep "%" and "/" out of the path: some proxies reject %25 and %2F.
    await page.goto(`/r/${code}/stats/${playerId(name)}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await expect(page.getByTestId("stats-empty")).toBeVisible();
  }
  await ctx.close();
});

test("a stats id that is not a player shows Player not found, and an old name link moves to the id", async ({
  browser,
}) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  // Decodes past the last code point: used to throw and blank the page.
  await page.goto(`/r/${code}/stats/97-_vw`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Player not found");
  await expect(page.getByRole("link", { name: `Back to room ${code}` })).toBeVisible();
  // Old links carried the name itself; once Ann has thrown, /stats/Ann moves to her id.
  await page.goto(`/r/${code}/remote`);
  await expectOpen(page);
  await page.getByLabel("Player 1 name").fill("Ann");
  await page.getByRole("button", { name: "Start game" }).click();
  await tap(page, "T20");
  await expect(slot(page, 0)).toHaveAccessibleName(/^T20 /);
  await page.goto(`/r/${code}/stats/Ann`);
  await expect(page).toHaveURL(`/r/${code}/stats/${playerId("Ann")}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ann");
  await expect(page.getByText("3-dart average")).toBeVisible();
  // A name without stats in this room is not a player here.
  await page.goto(`/r/${code}/stats/Nobody`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Player not found");
  await ctx.close();
});

test("when the server refuses Next player, the board closes again and the error shows", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  // The server refuses this takeout, as when a leg has reached its turn limit.
  await remote.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m)) as { type: string; id?: string };
      if (msg.type !== "takeout") return server.send(m);
      const error = { type: "error", code: "game-too-long", message: "A leg can have at most 300 turns", id: msg.id };
      setTimeout(() => ws.send(JSON.stringify(error)), 300);
    });
    server.onMessage((m) => ws.send(m));
  });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  for (const s of ["S1", "S1", "S1"]) await tap(remote, s);
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "true");
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "false");
  // The refusal takes the Next back: the visit is closed again, and the phone says what was not added and why.
  await expect(remote.getByText("Not added: Next player. A leg can have at most 300 turns.")).toBeVisible();
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "true");
  await expect(slot(remote, 2)).toHaveAccessibleName(/^S1 /);
  await ctx.close();
});

test("a Next the server answers with rate-limited is kept and sent again, not reported as refused", async ({
  browser,
}) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  let limited = 0;
  // The first takeout gets "too fast", as in a busy room; the resend goes through.
  await remote.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m)) as { type: string; id?: string };
      if (msg.type === "takeout" && limited === 0) {
        limited++;
        const error = { type: "error", code: "rate-limited", message: "This room is busy; slow down", id: msg.id };
        // At once: a server answers commands in the order they arrive.
        return void ws.send(JSON.stringify(error));
      }
      server.send(m);
    });
    server.onMessage((m) => ws.send(m));
  });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  for (const s of ["S1", "S1", "S1"]) await tap(remote, s);
  await remote.getByRole("button", { name: "Next player" }).click();
  await tap(remote, "T20");
  await expect(remote.getByTestId("remote-player")).toContainText("Player 2");
  await expect(remote.getByTestId("remote-player")).toContainText("441");
  await expect(slot(remote, 0)).toHaveAccessibleName(/^T20 60 points/, { timeout: 10_000 });
  expect(limited).toBe(1);
  await expect(remote.getByText(/Not added/)).toHaveCount(0);
  const room = (await (await remote.request.get(`/api/rooms/${code}`)).json()) as {
    game: { summary: { turnIndex: number } };
  };
  expect(room.game.summary.turnIndex).toBe(1);
  await ctx.close();
});
test("a screen that throws shows Something went wrong with Reload, and reports the error without personal data", async ({
  browser,
}) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  const id = playerId("Ann");
  // Stats the page cannot render: x01 is missing, so the stats screen throws while rendering.
  await page.route(`**/api/rooms/${code}/stats/${id}`, (route) =>
    route.fulfill({ json: { name: "Ann", games: 1, wins: 0, x01: null, cricket: null, heat: [] } }),
  );
  const report = page.waitForRequest((r) => r.url().endsWith("/api/client-errors") && r.method() === "POST");
  const response = page.waitForResponse((r) => r.url().endsWith("/api/client-errors"));
  await page.goto(`/r/${code}/stats/${id}`);
  await expect(page.getByTestId("crashed")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Something went wrong");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  const body = (await report).postDataJSON() as Record<string, string>;
  expect(Object.keys(body).sort()).toEqual(["message", "route", "stack", "version"]);
  expect(body.route).toBe("/r/:code/stats/:id");
  expect(body.message).toMatch(/null/);
  expect(body.version).toMatch(/\S/);
  // Nothing from the address bar: no room code, no player id.
  expect(JSON.stringify(body)).not.toContain(code);
  expect(JSON.stringify(body)).not.toContain(`/stats/${id}`);
  expect((await response).status()).toBe(204);
  // Reload carries on: the real stats load once the bad response is gone.
  await page.unroute(`**/api/rooms/${code}/stats/${id}`);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByTestId("stats-empty")).toBeVisible();
  await ctx.close();
});
test("a tap right after Next player counts on a slow network", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  // Every message from the server arrives 400 ms late, as on a busy phone network.
  await remote.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => void setTimeout(() => ws.send(m), 400));
  });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("501");
  for (const s of ["S1", "S1", "S1"]) await tap(remote, s);
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "true");
  // Next, then tap at once, before the server's new visit has arrived.
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.locator(".remote-board")).toHaveAttribute("aria-disabled", "false");
  await tap(remote, "T20");
  await expect(remote.getByTestId("remote-player")).toContainText("Player 2");
  await expect(slot(remote, 0)).toHaveAccessibleName(/^T20 /);
  await expect(remote.getByTestId("remote-player")).toContainText("441");
  await ctx.close();
});

test("taps keep counting when the phone is a whole visit behind", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  // Every message from the server arrives 800 ms late, so two quick visits are in flight at once.
  await remote.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => void setTimeout(() => ws.send(m), 800));
  });
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("501");
  const miss = remote.getByRole("button", { name: "Miss", exact: true });
  const next = remote.getByRole("button", { name: "Next player" });
  for (let i = 0; i < 3; i++) await miss.click();
  await next.click();
  for (let i = 0; i < 3; i++) await miss.click();
  // From the second Next on, the board must never stop taking taps while the server catches up.
  await remote.evaluate(() => {
    const board = document.querySelector(".remote-board")!;
    const w = window as unknown as { closedCount: number };
    w.closedCount = 0;
    new MutationObserver(() => {
      if (board.getAttribute("aria-disabled") === "true") w.closedCount++;
    }).observe(board, { attributes: true });
  });
  await next.click();
  // Both visits' answers arrive in this second, while the phone already shows Player 1's next visit.
  await remote.waitForTimeout(1200);
  await tap(remote, "T20");
  expect(await remote.evaluate(() => (window as unknown as { closedCount: number }).closedCount)).toBe(0);
  await expect(remote.getByTestId("remote-player")).toContainText("Player 1");
  await expect(slot(remote, 0)).toHaveAccessibleName(/^T20 /);
  await expect(remote.getByTestId("remote-player")).toContainText("441");
  await ctx.close();
});

/** A page's room connection that a test can cut, as when a phone loses Wi-Fi, and give back. */
async function cuttableSocket(page: Page) {
  let offline = false;
  let deaf = false;
  let cutAfterThrow = false;
  const open: { close: (o: { code: number }) => Promise<void> }[] = [];
  await page.routeWebSocket(/\/ws$/, (ws) => {
    // Deaf: the open socket goes silent, and a new one fails at once (as on a dead link), so the page keeps
    // retrying until restore() instead of waiting out a handshake whose welcome would be swallowed.
    if (offline || deaf) return void ws.close({ code: 1001 });
    const server = ws.connectToServer();
    open.push(ws);
    ws.onMessage((m) => {
      server.send(m);
      // The dart reaches the server, but the connection dies before its answer comes back.
      if (cutAfterThrow && (JSON.parse(String(m)) as { type: string }).type === "throw") {
        cutAfterThrow = false;
        offline = true;
        void ws.close({ code: 1001 });
      }
    });
    server.onMessage((m) => {
      if (!deaf) ws.send(m);
    });
  });
  return {
    /** The server's answers stop arriving, while the page keeps sending. */
    deafen() {
      deaf = true;
    },
    cut() {
      offline = true;
      open.splice(0).forEach((s) => void s.close({ code: 1001 }));
    },
    restore() {
      offline = false;
      deaf = false;
    },
    cutAfterNextThrow() {
      cutAfterThrow = true;
    },
  };
}

test("offline mid-visit, taps and Next are kept and sent in order when the connection is back", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const code = await apiRoom(scoreboard);
  const socket = await cuttableSocket(remote);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await tap(remote, "T20");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("441");

  // Mid-visit the Wi-Fi drops. Scoring carries on.
  socket.cut();
  await expect(remote.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  await tap(remote, "T20");
  await tap(remote, "T20");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^T20 waiting/);
  await expect(remote.getByTestId("remote-hint")).toHaveText("Kept, and sent once you're back online");
  await expect(remote.getByTestId("phone-bar")).toContainText("Offline · 2 waiting");
  await remote.getByRole("button", { name: "Next player" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await tap(remote, "S5");
  // Undo takes back what was not sent yet.
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(remote.getByText("Took back S5 (not sent yet)")).toBeVisible();
  await tap(remote, "S1");
  await expect(remote.getByTestId("remote-player")).toContainText("500");
  await shot(remote, "remote-offline-waiting");
  // The TV has seen none of it.
  await expect(scoreboard.getByTestId("score-0")).toHaveText("441");

  socket.restore();
  await expectOpen(remote, 20_000);
  // Everything arrives in order: Ann's 180, the Next, Bob's S1.
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  await expect(scoreboard.getByTestId("score-1")).toHaveText("500");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("321");
  await expect(slot(remote, 0)).toHaveAccessibleName(/^S1 1 points/);
  await expect(remote.getByText(/waiting/)).toHaveCount(0);
  await scoreboardContext.close();
  await remoteContext.close();
});

test("darts kept offline are refused visibly when another device moved the game on", async ({ browser }) => {
  const phoneContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const otherContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await phoneContext.newPage();
  const other = await otherContext.newPage();
  const code = await apiRoom(phone);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await tap(phone, "T20");
  await other.goto(`/r/${code}/remote`);
  await expect(other.getByTestId("remote-player")).toContainText("441");

  socket.cut();
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  await tap(phone, "T19");
  await tap(phone, "T18");
  // Meanwhile someone scores the second dart on another phone.
  await tap(other, "S1");
  await expect(other.getByTestId("remote-player")).toContainText("440");

  socket.restore();
  await expectOpen(phone, 20_000);
  await expect(phone.getByText("Not added: T19, T18. The game moved on before this was sent.")).toBeVisible();
  await shot(phone, "remote-queued-refused");
  // The phone shows the game as it is: T20 and the other phone's S1.
  await expect(slot(phone, 1)).toHaveAccessibleName(/^S1 1 points/);
  await expect(phone.getByTestId("remote-player")).toContainText("440");
  await expect(other.getByTestId("remote-player")).toContainText("440");
  await phoneContext.close();
  await otherContext.close();
});

test("a dart that reached the server before the connection died is not added twice", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-player")).toContainText("501");
  socket.cutAfterNextThrow();
  await tap(phone, "T20");
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  await expect(slot(phone, 0)).toHaveAccessibleName(/^T20 waiting/);
  socket.restore();
  await expectOpen(phone, 20_000);
  // The server says it already has it: no second T20, and no refusal.
  await expect(slot(phone, 0)).toHaveAccessibleName(/^T20 60 points/);
  await expect(slot(phone, 1)).toHaveAccessibleName(/^Dart 2/);
  await expect(phone.getByTestId("remote-player")).toContainText("441");
  await expect(phone.getByText(/Not added/)).toHaveCount(0);
  const state = (await (await phone.request.get(`/api/rooms/${code}`)).json()) as { game: { turns: unknown[][] } };
  expect(state.game.turns[0]).toHaveLength(1);
  await ctx.close();
});
test("asks before a correction that takes away the darts after it", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const remote = await ctx.newPage();
  const code = await apiRoom(remote);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByRole("button", { name: "More legs" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await pressNext(remote);
  await pressNext(remote);
  for (const s of ["T20", "T11", "D14"]) await tap(remote, s);
  await remote.getByRole("button", { name: "Next leg" }).click();
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  await tap(remote, "S20");
  await tap(remote, "S5");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^S5 /);

  // Ann's D14 was an S14, so she didn't win. Bob's two darts would go.
  const last = remote.getByRole("group", { name: "Last visit, Ann" }).getByRole("button");
  const hint = remote.getByTestId("remote-hint");
  await last.nth(2).click();
  await tap(remote, "S14");
  await expect(hint).toHaveText("Then it's no win any more, and the darts after it go. Tap S14 again to do that.");
  await expect(remote.getByTestId("remote-player")).toContainText("Bob");
  // It can be left as it was.
  await last.nth(2).click();
  await expect(hint).toHaveText("Tap where the dart landed");
  await expect(slot(remote, 1)).toHaveAccessibleName(/^S5 /);

  await last.nth(2).click();
  await tap(remote, "S14");
  await expect(hint).toContainText("Tap S14 again");
  await remote.waitForTimeout(600);
  await tap(remote, "S14");
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
  await expect(slot(remote, 2)).toHaveAccessibleName(/^S14 /);
  await ctx.close();
});

test("plays a first-to-2 match: leg won screen, next leg, match over", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByRole("button", { name: "More legs" }).click();
  await expect(remote.getByTestId("legs-value")).toHaveText("First to 2");
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  await expect(scoreboard.getByTestId("game-label")).toContainText("First to 2 legs");
  await expect(scoreboard.getByTestId("leg")).toHaveText(" · Leg 1");

  const visit = async (darts: string[], end = true) => {
    for (const s of darts) await tap(remote, s);
    if (end) await pressNext(remote);
  };
  // Leg 1: Ann 180, Bob misses, Ann checks out 121 (T20 T11 D14).
  await visit(["T20", "T20", "T20"]);
  await visit(["MISS", "MISS", "MISS"]);
  await visit(["T20", "T11", "D14"], false);
  await expect(scoreboard.getByTestId("leg-winner")).toHaveText("Ann wins leg 1");
  await expect(remote.getByRole("button", { name: "Next leg" })).toBeVisible();
  await remote.getByRole("button", { name: "Next leg" }).click();

  // Leg 2: Bob throws first. The remote still shows Ann's winning visit from leg 1 as the last visit.
  await expect(scoreboard.getByTestId("leg")).toHaveText(" · Leg 2");
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  await expect(remote.getByText("Last visit · Ann")).toBeVisible();

  // Undo goes back across the leg boundary: the leg-won screen returns, then the winning dart comes off.
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(scoreboard.getByTestId("leg-winner")).toHaveText("Ann wins leg 1");
  await remote.getByRole("button", { name: "Undo" }).click();
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Ann");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("28");
  await expect(scoreboard.getByTestId("leg")).toHaveText(" · Leg 1");
  await tap(remote, "D14");
  await expect(scoreboard.getByTestId("leg-winner")).toHaveText("Ann wins leg 1");
  await remote.getByRole("button", { name: "Next leg" }).click();
  await expect(scoreboard.getByTestId("leg")).toHaveText(" · Leg 2");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("301");

  await visit(["MISS", "MISS", "MISS"]);
  await visit(["T20", "T20", "T20"]);
  // A reloaded TV picks up leg 2 where it is: Bob to throw in round 2, Ann on 121 with a leg won.
  await scoreboard.reload();
  await expect(scoreboard.getByTestId("leg")).toHaveText(" · Leg 2");
  await expect(scoreboard.getByTestId("round")).toHaveText("Round 2");
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  await expect(scoreboard.getByTestId("score-0")).toHaveText("121");
  await visit(["MISS", "MISS", "MISS"]);
  await visit(["T20", "S20", "S1"]);
  await visit(["MISS", "MISS", "MISS"]);
  await visit(["D20"], false);
  await expect(scoreboard.getByTestId("winner")).toHaveText("Ann wins, 2 legs to 0");
  await expect(scoreboard.getByTestId("legs-0")).toHaveText("2");
  // Match stats cover both legs: 602 points in 13 darts is 138.9 (leg 2 alone would be 129.0).
  await expect(scoreboard.getByTestId("avg-0")).toHaveText("138.9");
  // So does the heatmap: all 13 of Ann's darts were tapped on the board (leg 2 alone has 7).
  await expect(scoreboard.getByLabel("Heatmap of 13 darts")).toBeVisible();
  await scoreboardContext.close();
  await remoteContext.close();
});

test("rematch in one tap from the remote or the TV: same settings, the next player throws first", async ({
  browser,
}) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  const visit = async (darts: string[], end = true) => {
    for (const s of darts) await tap(remote, s);
    if (end) await pressNext(remote);
  };
  // Game 1: Ann throws first and checks out.
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Ann");
  await visit(["T20", "T20", "T20"]);
  await visit(["MISS", "MISS", "MISS"]);
  await visit(["T20", "T11", "D14"], false);
  await expect(scoreboard.getByTestId("winner")).toHaveText("Ann wins");
  await expect(scoreboard.getByText("In a rematch, Bob throws first.")).toBeVisible();
  await expect(remote.getByText("Same game, Bob throws first.", { exact: false })).toBeVisible();
  // One main action: Rematch is brass, the new-game form's Start game below it is not.
  await expect(remote.locator(".k-btn--primary")).toHaveText(["Rematch"]);

  // Rematch from the remote: the same 301 double out, with Bob first.
  await remote.getByRole("button", { name: "Rematch" }).click();
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  await expect(scoreboard.getByTestId("game-label")).toContainText("301 · Double out");
  await expect(scoreboard.getByTestId("score-1")).toHaveText("301");
  await visit(["T20", "T20", "T20"]);
  await visit(["MISS", "MISS", "MISS"]);
  await visit(["T20", "T11", "D14"], false);
  await expect(scoreboard.getByTestId("winner")).toHaveText("Bob wins");

  // Rematch from the TV: Ann first again.
  await scoreboard.getByRole("button", { name: "Rematch" }).click();
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Ann");
  await expect(remote.getByTestId("remote-player")).toContainText("Ann");
  await expect(remote.getByTestId("remote-player")).toContainText("301");
  await scoreboardContext.close();
  await remoteContext.close();
});
test("a page from before an update asks for a reload", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const code = await apiRoom(page);
  // The server closes a hello from another protocol version with 4426.
  await page.routeWebSocket(/\/ws$/, (ws) => {
    ws.onMessage(() => void ws.close({ code: 4426, reason: "protocol changed" }));
  });
  await page.goto(`/r/${code}/remote`);
  await expect(page.getByTestId("room-unavailable")).toHaveAttribute("data-reason", "outdated");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Knurl was updated");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await ctx.close();
});

test("the landing page links to a plain privacy note", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await expect(page.getByText("set Knurl to keep the full address, or none", { exact: false })).toBeVisible();
  await expect(page.getByText("A room that nobody has used for 30 days is deleted", { exact: false })).toBeVisible();
  // Knurl's own log is not the whole story on the demo, and the page says so.
  await expect(
    page.getByText("reverse proxy keeps an access log with the full IP address", { exact: false }),
  ).toBeVisible();
  await shot(page, "privacy");
  await ctx.close();
});

test("a phone with 65 unanswered commands rejoins, and each is applied once", async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-player")).toContainText("501");
  // The link goes dead: the phone still sends, but no answer comes back.
  socket.deafen();
  const miss = phone.getByRole("button", { name: "Miss", exact: true });
  const next = phone.getByRole("button", { name: "Next player" });
  for (let visit = 0; visit < 16; visit++) {
    for (let d = 0; d < 3; d++) await miss.click();
    await next.click();
  }
  await miss.click();
  // 65 commands sent without an answer; the hello lists the last 64 and the oldest is acked when resent.
  socket.cut();
  socket.restore();
  await expectOpen(phone, 20_000);
  // The room's budget lets the queue in over a few seconds, in order.
  const position = async () => {
    const room = (await (await phone.request.get(`/api/rooms/${code}`)).json()) as {
      game: { turns: unknown[][]; summary: { turnIndex: number } };
    };
    return [room.game.summary.turnIndex, room.game.turns.at(-1)!.length];
  };
  await expect.poll(position, { timeout: 60_000 }).toEqual([16, 1]);
  await expect(phone.getByText(/waiting/i)).toHaveCount(0);
  await expect(phone.getByText(/Not added/)).toHaveCount(0);
  await ctx.close();
});

test("a full queue takes no more darts and says so, and empties when the connection is back", async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-player")).toContainText("501");
  socket.cut();
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting");
  const miss = phone.getByRole("button", { name: "Miss", exact: true });
  const next = phone.getByRole("button", { name: "Next player" });
  for (let visit = 0; visit < 25; visit++) {
    for (let d = 0; d < 3; d++) await miss.click();
    await next.click();
  }
  // 100 waiting: nothing more is taken, and the phone says why.
  await expect(miss).toBeDisabled();
  await expect(next).toBeDisabled();
  await expect(phone.locator(".remote-board")).toHaveAttribute("aria-disabled", "true");
  await expect(phone.getByTestId("remote-hint")).toHaveText(
    "Too many darts waiting (75 darts and Next player 25×). Reconnect to send them, then carry on",
  );
  socket.restore();
  await expectOpen(phone, 20_000);
  const turn = async () =>
    ((await (await phone.request.get(`/api/rooms/${code}`)).json()) as { game: { summary: { turnIndex: number } } })
      .game.summary.turnIndex;
  await expect.poll(turn, { timeout: 60_000 }).toBe(25);
  await expect(phone.getByText(/waiting/i)).toHaveCount(0);
  await expect(miss).toBeEnabled();
  await expect(phone.getByText(/Not added/)).toHaveCount(0);
  await ctx.close();
});

/**
 * Replaces the browser's speech with a recorder, so tests can read what the caller says. `voices` are the
 * voices the browser lists; the page's visibility can be switched with setVisible.
 */
async function recordSpeech(
  page: Page,
  voices: { name: string; lang: string; localService: boolean }[] = [
    { name: "Test voice", lang: "en-GB", localService: true },
  ],
) {
  await page.addInitScript((list) => {
    const w = window as unknown as { spoken: string[]; visible: boolean; setVisible: (v: boolean) => void };
    w.spoken = [];
    w.visible = true;
    w.setVisible = (v) => {
      w.visible = v;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (w.visible ? "visible" : "hidden"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !w.visible });
    class Utterance {
      lang = "";
      voice: unknown = null;
      constructor(public text: string) {}
    }
    const voiceObjects = list.map((v) => ({ ...v, voiceURI: v.name, default: false }));
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speaking: false,
        pending: false,
        speak: (u: Utterance) => void w.spoken.push(u.text),
        cancel: () => {},
        getVoices: () => voiceObjects,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
  }, voices);
  return () => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken);
}
test("the TV calls scores when its caller is on, and remembers the setting", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const spoken = await recordSpeech(scoreboard);
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("radio", { name: "301" }).click();
  await remote.getByLabel("Player 1 name").fill("Ann");
  await remote.getByLabel("Player 2 name").fill("Bob");
  await remote.getByRole("button", { name: "Start game" }).click();
  const visit = async (darts: string[], end = true) => {
    for (const s of darts) await tap(remote, s);
    if (end) await pressNext(remote);
  };
  // Off by default: a visit goes by in silence.
  const caller = scoreboard.getByRole("button", { name: /^Caller/ });
  await expect(caller).toHaveText("Caller off");
  await expect(caller).toHaveAttribute("aria-pressed", "false");
  await visit(["S1", "S1", "S1"]);
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  expect(await spoken()).toEqual([]);

  await caller.click();
  await expect(caller).toHaveText("Caller on");
  await expect(scoreboard.getByRole("checkbox", { name: "Call finishes" })).toBeChecked();
  await shot(scoreboard, "tv-caller-on");
  // Bob 180 (121 left); Ann no score (298 is no finish); Bob starts his visit on 121 and checks out.
  await visit(["T20", "T20", "T20"]);
  await visit(["MISS", "MISS", "MISS"]);
  await expect(scoreboard.getByTestId("current-player")).toHaveText("Bob");
  await visit(["T20", "T11", "D14"], false);
  await expect(scoreboard.getByTestId("winner")).toHaveText("Bob wins");
  await expect
    .poll(spoken)
    .toEqual([
      "Caller on",
      "One hundred and eighty!",
      "No score",
      "Bob, you require one hundred and twenty-one",
      "Game shot",
    ]);

  // Remembered on this TV, with the finishes option.
  await scoreboard.reload();
  await expect(scoreboard.getByRole("button", { name: /^Caller/ })).toHaveText("Caller on");
  await scoreboard.getByRole("checkbox", { name: "Call finishes" }).uncheck();
  await scoreboard.reload();
  await expect(scoreboard.getByRole("checkbox", { name: "Call finishes" })).not.toBeChecked();
  await scoreboardContext.close();
  await remoteContext.close();
});

test("the caller stays silent while the TV page is hidden, and carries on when it is back", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const spoken = await recordSpeech(scoreboard);
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await scoreboard.getByRole("button", { name: /^Caller/ }).click();
  await expect.poll(spoken).toEqual(["Caller on"]);
  const setVisible = (v: boolean) =>
    scoreboard.evaluate((v) => (window as unknown as { setVisible: (v: boolean) => void }).setVisible(v), v);
  // The TV's tab is hidden: the visit still arrives, but nothing is said, now or later.
  await setVisible(false);
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await pressNext(remote);
  await expect(scoreboard.getByTestId("current-player")).toContainText("Player 2");
  await setVisible(true);
  await scoreboard.waitForTimeout(300);
  expect(await spoken()).toEqual(["Caller on"]);
  // Visible again: the next visit is called.
  for (const s of ["S1", "S1", "S1"]) await tap(remote, s);
  await expect.poll(spoken).toEqual(["Caller on", "Three"]);
  await scoreboardContext.close();
  await remoteContext.close();
});

test("with two cameras the caller waits for the second one, which can still move a dart over a wire", async ({
  browser,
}) => {
  const ctx = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const scoreboard = await ctx.newPage();
  const spoken = await recordSpeech(scoreboard);
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  const remote = await ctx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await remote.getByRole("button", { name: "Start game" }).click();
  await scoreboard.getByRole("button", { name: /^Caller/ }).click();
  await expect.poll(spoken).toEqual(["Caller on"]);
  await scoreboard.evaluate(async (room) => {
    const sees: Record<string, (visit: number, dart: number, segment: string, x: number, y: number) => void> = {};
    for (const id of ["left", "right"]) {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      const joined = new Promise((r) => (ws.onmessage = r));
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role: "camera" }));
      await joined;
      ws.send(JSON.stringify({ type: "camera.status", status: "watching", view: id }));
      sees[id] = (visit, dart, segment, x, y) =>
        ws.send(
          JSON.stringify({
            ...{ type: "throw", source: id, op: `${id}-${visit}-${dart}` },
            ...{ dart: { segment, x, y, confidence: 0.9 }, view: { id, visit, dart } },
          }),
        );
    }
    Object.assign(window, { sees });
  }, code);
  const sees = (id: string, dart: number, segment: string, x: number, y: number) =>
    scoreboard.evaluate(
      ([i, ...rest]) => (window as unknown as { sees: Record<string, (...a: unknown[]) => void> }).sees[i]!(1, ...rest),
      [id, dart, segment, x, y] as const,
    );
  for (const [i, [segment, x, y]] of (
    [
      ["S19", -40, 125],
      ["S7", -76, 105],
    ] as const
  ).entries()) {
    for (const id of ["left", "right"]) await sees(id, i + 1, segment, x, y);
    await scoreboard.waitForTimeout(1100);
  }
  // 1 mm on the side of the 20, and then 3 mm on the side of the 1.
  await sees("left", 3, "T20", 14.97, -100.9);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("415");
  await scoreboard.waitForTimeout(300);
  await sees("right", 3, "T1", 18.92, -100.27);
  await expect(scoreboard.getByTestId("score-0")).toHaveText("472");
  await expect.poll(spoken).toEqual(["Caller on", "Twenty-nine"]);
  await scoreboard.waitForTimeout(1500);
  expect(await spoken()).toEqual(["Caller on", "Twenty-nine"]);
  await ctx.close();
});

test("without a voice on the device the caller cannot be switched on and says why", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const scoreboard = await ctx.newPage();
  // Only an online voice: using it would send every phrase, names included, to a speech service.
  const spoken = await recordSpeech(scoreboard, [
    { name: "Google UK English Female", lang: "en-GB", localService: false },
  ]);
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  const remote = await ctx.newPage();
  await remote.goto(`/r/${code}/remote`);
  await remote.getByRole("button", { name: "Start game" }).click();
  const caller = scoreboard.getByRole("button", { name: /^Caller/ });
  await expect(caller).toBeDisabled();
  await expect(scoreboard.getByText("No voice on this device")).toBeVisible();
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await expect(scoreboard.getByTestId("current-player")).toContainText("Player 1");
  expect(await spoken()).toEqual([]);
  await ctx.close();
});

test("the phone shows offline as soon as the browser loses the network, keeps scoring, and catches up", async ({
  browser,
}) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-player")).toContainText("501");
  await ctx.setOffline(true);
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting", { timeout: 2000 });
  await tap(phone, "T20");
  await expect(slot(phone, 0)).toHaveAccessibleName(/^T20 waiting/);
  await ctx.setOffline(false);
  await expectOpen(phone, 5000);
  await expect(slot(phone, 0)).toHaveAccessibleName(/^T20 60 points/);
  await ctx.close();
});

test("a connection that silently stops answering counts as lost within seconds", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await phone.getByRole("button", { name: "Start game" }).click();
  await expect(phone.getByTestId("remote-player")).toContainText("501");
  // Nothing comes back any more, but the socket stays open: only the missing pongs tell.
  socket.deafen();
  const lostAt = Date.now();
  await expect(phone.getByTestId("connection")).toHaveAttribute("data-status", "reconnecting", { timeout: 15_000 });
  expect(Date.now() - lostAt).toBeLessThan(13_000);
  await tap(phone, "S5");
  await expect(slot(phone, 0)).toHaveAccessibleName(/^S5 waiting/);
  socket.restore();
  await expectOpen(phone, 20_000);
  await expect(slot(phone, 0)).toHaveAccessibleName(/^S5 5 points/);
  await ctx.close();
});

test("the caller stays silent about visits played while the TV was disconnected", async ({ browser }) => {
  const scoreboardContext = await newContext(browser, { viewport: { width: 1280, height: 720 } });
  const remoteContext = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const scoreboard = await scoreboardContext.newPage();
  const remote = await remoteContext.newPage();
  const spoken = await recordSpeech(scoreboard);
  const tvSocket = await cuttableSocket(scoreboard);
  const code = await apiRoom(scoreboard);
  await scoreboard.goto(`/r/${code}/scoreboard`);
  await remote.goto(`/r/${code}/remote`);
  await expectOpen(remote);
  await remote.getByRole("button", { name: "Start game" }).click();
  await scoreboard.getByRole("button", { name: /^Caller/ }).click();
  await expect.poll(spoken).toEqual(["Caller on"]);
  // The TV loses its connection while a whole visit is played.
  tvSocket.cut();
  await expect(scoreboard.getByText("Connection lost", { exact: false })).toBeVisible({ timeout: 15_000 });
  for (const s of ["T20", "T20", "T20"]) await tap(remote, s);
  await pressNext(remote);
  tvSocket.restore();
  await expect(scoreboard.getByTestId("current-player")).toContainText("Player 2", { timeout: 20_000 });
  // Catching up says nothing about the 180 it missed.
  await scoreboard.waitForTimeout(300);
  expect(await spoken()).toEqual(["Caller on"]);
  // The next visit, seen live, is called.
  for (const s of ["S1", "S1", "S1"]) await tap(remote, s);
  await expect.poll(spoken).toEqual(["Caller on", "Three"]);
  await scoreboardContext.close();
  await remoteContext.close();
});

test("a hidden page keeps its connection when the browser runs its timers only once a minute", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  // Hide and show the page as a background tab or a phone with its screen off would.
  await phone.addInitScript(() => {
    const w = window as unknown as { visible: boolean; setVisible: (v: boolean) => void };
    w.visible = true;
    w.setVisible = (v) => {
      w.visible = v;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (w.visible ? "visible" : "hidden"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !w.visible });
  });
  const setVisible = (v: boolean) =>
    phone.evaluate((v) => (window as unknown as { setVisible: (v: boolean) => void }).setVisible(v), v);
  let sockets = 0;
  let pings = 0;
  await phone.routeWebSocket(/\/ws$/, (ws) => {
    sockets++;
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (String(m).includes('"ping"')) pings++;
      server.send(m);
    });
    server.onMessage((m) => ws.send(m));
  });
  await phone.clock.install();
  await phone.goto(`/r/${code}/remote`);
  await expectOpen(phone);
  await setVisible(false);
  const pingsBefore = pings;
  // In a background tab the timers get one turn a minute.
  for (let i = 0; i < 3; i++) {
    await phone.clock.fastForward(60_000);
    await phone.waitForTimeout(200);
  }
  await expectOpen(phone);
  expect(sockets).toBe(1);
  // No pings while hidden, so no radio wake-ups either.
  expect(pings).toBe(pingsBefore);
  // Back in view, the connection is checked at once.
  await setVisible(true);
  await expect.poll(() => pings).toBeGreaterThan(pingsBefore);
  await expectOpen(phone);
  expect(sockets).toBe(1);
  await ctx.close();
});

test("a phone woken on a dead connection shows reconnecting within a few seconds", async ({ browser }) => {
  const ctx = await newContext(browser, { viewport: { width: 412, height: 900 } });
  const phone = await ctx.newPage();
  const code = await apiRoom(phone);
  await phone.addInitScript(() => {
    const w = window as unknown as { visible: boolean; setVisible: (v: boolean) => void };
    w.visible = true;
    w.setVisible = (v) => {
      w.visible = v;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (w.visible ? "visible" : "hidden"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !w.visible });
  });
  const setVisible = (v: boolean) =>
    phone.evaluate((v) => (window as unknown as { setVisible: (v: boolean) => void }).setVisible(v), v);
  const socket = await cuttableSocket(phone);
  await phone.goto(`/r/${code}/remote`);
  const connection = phone.getByTestId("connection");
  await expectOpen(phone);
  // Screen off; meanwhile the link dies without the socket closing.
  await setVisible(false);
  socket.deafen();
  await phone.waitForTimeout(500);
  const wokeAt = Date.now();
  await setVisible(true);
  await expect(connection).toHaveAttribute("data-status", "reconnecting", { timeout: 6000 });
  expect(Date.now() - wokeAt).toBeLessThan(5000);
  socket.restore();
  await expectOpen(phone, 20_000);
  await ctx.close();
});
