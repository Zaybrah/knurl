import { expect, test, type Page } from "@playwright/test";

/**
 * What a page's WebSockets did, for test failures: the server's welcome and errors, and closes. Playwright
 * can't see close codes, but the server sends an error message before every close it makes.
 */
const socketLogs = new WeakMap<Page, string[]>();

export function watchSockets(page: Page): void {
  if (socketLogs.has(page)) return;
  const log: string[] = [];
  socketLogs.set(page, log);
  const t0 = Date.now();
  const note = (s: string) => {
    log.push(`+${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`);
    if (log.length > 30) log.shift();
  };
  page.on("websocket", (ws) => {
    note(`open ${ws.url()}`);
    ws.on("framereceived", (f) => {
      try {
        const m = JSON.parse(String(f.payload)) as { type?: string; code?: string; message?: string };
        if (m.type === "welcome" || m.type === "error")
          note(`${m.type}${m.code ? ` ${m.code}` : ""}${m.message ? `: ${m.message}` : ""}`);
      } catch {
        // not JSON
      }
    });
    ws.on("socketerror", (e) => note(`socket error: ${e}`));
    ws.on("close", () => note("closed"));
  });
}

/** Waits out the room limit for the seconds the server asked for, extending the test's timeout to match. */
async function waitForRoomLimit(page: Page, retryAfter: string | undefined) {
  const ms = (Number(retryAfter ?? 60) + 1) * 1000;
  test.info().setTimeout(test.info().timeout + ms);
  await page.waitForTimeout(ms);
}

const roomAnswers = new WeakMap<Page, string>();

/**
 * Creates a room through the API. A deployment allows 10 rooms per minute from one address, and the suite
 * creates more than that, so on a 429 this waits as long as Retry-After says and tries again.
 */
export async function apiRoom(page: Page): Promise<string> {
  watchSockets(page);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await page.request.post("/api/rooms");
    roomAnswers.set(
      page,
      `POST /api/rooms: ${res.status()}${res.headers()["retry-after"] ? `, Retry-After ${res.headers()["retry-after"]}` : ""}`,
    );
    if (res.status() === 201) {
      const { code } = (await res.json()) as { code?: unknown };
      if (typeof code !== "string" || code === "") throw new Error(`POST /api/rooms: 201 without a room code`);
      return code;
    }
    if (res.status() !== 429) throw new Error(`POST /api/rooms: ${res.status()}`);
    await waitForRoomLimit(page, res.headers()["retry-after"]);
  }
  throw new Error("POST /api/rooms: still rate-limited");
}

/** Creates a room from the home page, as a person would, waiting out the room limit like apiRoom. */
export async function createRoomInUi(page: Page) {
  watchSockets(page);
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto("/");
    const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/rooms"));
    await page.getByRole("button", { name: "Create a room" }).click();
    const res = await response;
    if (res.status() !== 429) return;
    await waitForRoomLimit(page, res.headers()["retry-after"]);
  }
  throw new Error("Create a room: still rate-limited");
}

/**
 * Waits for the page's room connection to be open. On failure it says why: the connection status (or the
 * final screen shown instead), the last room creation, and what the page's sockets did.
 */
export async function expectOpen(page: Page, timeout = 10_000): Promise<void> {
  watchSockets(page);
  try {
    await expect(page.getByTestId("connection")).toHaveAttribute("data-status", "open", { timeout });
  } catch (e) {
    const status = await page
      .getByTestId("connection")
      .getAttribute("data-status", { timeout: 500 })
      .catch(() => "(no connection status shown)");
    const unavailable = await page
      .getByTestId("room-unavailable")
      .getAttribute("data-reason", { timeout: 500 })
      .catch(() => null);
    const details = [
      `url: ${page.url()}`,
      `connection status: ${status}`,
      ...(unavailable ? [`room unavailable: ${unavailable}`] : []),
      roomAnswers.get(page) ?? "no room created through apiRoom on this page",
      "sockets:",
      ...(socketLogs.get(page) ?? ["(not watched)"]),
    ].join("\n  ");
    throw new Error(`The room connection did not open.\n  ${details}`, { cause: e });
  }
}

/** What the camera page says when it sees the board: without a game, or during one. */
export const SEES_BOARD = /^(Board found|Counting darts)$/;

/** On a phone that is asked who counts, or one on which people tap. */
export const letCameraCount = (camera: Page) => camera.getByRole("button", { name: "Try the camera" }).click();

/**
 * Sends this over one of the page's own sockets, and waits until the server has handled it: over the internet a later
 * message on another connection can be there first. A server answers one connection in order, so a pong is enough.
 */
export const handled = (page: Page, socket: string | number, m: object) =>
  page.evaluate(
    ([name, text]) =>
      new Promise<void>((resolve, reject) => {
        const ws = (window as unknown as { sockets: Record<string, WebSocket> }).sockets[name]!;
        const heard: string[] = [];
        const done = (then: () => void) => {
          clearTimeout(late);
          ws.removeEventListener("message", hear);
          then();
        };
        const hear = (e: MessageEvent) => {
          heard.push(String(e.data).slice(0, 200));
          if ((JSON.parse(String(e.data)) as { type: string }).type === "pong") done(resolve);
        };
        const late = setTimeout(
          () => done(() => reject(new Error(`No pong (socket ${ws.readyState}) after ${text}: ${heard.join(" ")}`))),
          10_000,
        );
        ws.addEventListener("message", hear);
        ws.send(text);
        ws.send('{"type":"ping"}');
      }),
    [String(socket), JSON.stringify(m)] as const,
  );
