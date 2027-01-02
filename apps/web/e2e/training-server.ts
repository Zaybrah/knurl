import type { BoardPhone } from "@knurl/protocol/board-session";
import { packPicture, type TrainingReason } from "@knurl/protocol/training";
import { packLog, TRAINING_LOG_CONTENT_TYPE } from "@knurl/protocol/training-log";
import type { Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const TRAINING_CODE = "e2e-Private-Code-123456";
const PORT = Number(process.env.E2E_PORT ?? 18732) + 1;
export const TRAINING_URL = `http://127.0.0.1:${PORT}`;

/** A Knurl of its own that collects training pictures: the usual test server has no code, like most servers. */
export const trainingServer = (maxMb = 2000, settings: Record<string, string> = {}) =>
  ownServer(PORT, {
    TRAINING_CODE,
    TRAINING_MAX_MB: String(maxMb),
    // The computer that runs the tests may have a fuller disk.
    TRAINING_MIN_FREE_GB: "1",
    ...settings,
  });

/** A Knurl beside the usual test server, with other settings. */
export async function ownServer(port: number, settings: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "knurl-e2e-own-"));
  const server = spawn(process.execPath, ["../server/dist/main.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATABASE_PATH: join(dir, "knurl.db"),
      PUBLIC_DIR: "dist",
      LOG_LEVEL: "warn",
      ROOMS_PER_MINUTE: "1000",
      READS_PER_MINUTE: "100000",
      ...settings,
    },
    stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    if (
      await fetch(`http://127.0.0.1:${port}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 100) throw new Error(`The server on port ${port} didn't start`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    /** Changes something in its database, as another server could. */
    change: (sql: string, ...values: string[]) => {
      // The server can be writing at the same moment.
      const db = new DatabaseSync(join(dir, "knurl.db"), { timeout: 5000 });
      db.prepare(sql).run(...values);
      db.close();
    },
    stop: async () => {
      const gone = new Promise((r) => server.once("exit", r));
      server.kill();
      await gone;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

export const asOwner = (method: string, path = "", body?: object) =>
  fetch(`${TRAINING_URL}/api/training${path}`, {
    method,
    headers: { authorization: `Code ${TRAINING_CODE}`, ...(body && { "content-type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });

export async function addPhone(): Promise<{ id: number; key: string; deletes: number }> {
  return (await (await asOwner("POST", "/phones")).json()) as { id: number; key: string; deletes: number };
}

/** A visitor's phone, that is the camera in this room for as long as the page is open. */
export async function addVisitor(page: Page, room: string): Promise<string> {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const status = await page.evaluate(
    async ([code, theirs]) => {
      const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
      await new Promise((r) => (ws.onopen = r));
      const joined = new Promise<string>((resolve) => {
        ws.onmessage = ({ data }) => {
          const m = JSON.parse(String(data)) as { type: string; clientId: string };
          if (m.type === "welcome") resolve(m.clientId);
        };
      });
      ws.send(JSON.stringify({ type: "hello", protocol: 4, room: code, role: "camera" }));
      const body = JSON.stringify({ key: theirs, room: code, clientId: await joined });
      const headers = { "content-type": "application/json" };
      return (await fetch("/api/training/phones/visitor", { method: "POST", headers, body })).status;
    },
    [room, key] as const,
  );
  if (status !== 201) throw new Error(`The visitor's phone wasn't let in: ${status}`);
  return key;
}

/** The number a phone has now: another one after each delete of its pictures. */
async function numberOf(key: string): Promise<number> {
  const res = await fetch(`${TRAINING_URL}/api/training/phone`, { headers: { authorization: `Bearer ${key}` } });
  return ((await res.json()) as { deletes?: number }).deletes ?? 0;
}

/** A room with a running game, made over the WebSocket. */
export async function playedRoom(page: Page): Promise<{ room: string; game: string }> {
  if (!page.url().startsWith(TRAINING_URL)) await page.goto(`${TRAINING_URL}/privacy`);
  return page.evaluate(async () => {
    const { code } = (await (await fetch("/api/rooms", { method: "POST" })).json()) as { code: string };
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((r) => (ws.onopen = r));
    const game = new Promise<string>((resolve) => {
      ws.onmessage = ({ data }) => {
        const m = JSON.parse(String(data)) as { type: string; game?: { id: string } | null };
        if (m.type === "state" && m.game) resolve(m.game.id);
      };
    });
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room: code, role: "remote" }));
    ws.send(JSON.stringify({ type: "game.start", config: { kind: "x01", players: ["Annemarie"], startScore: 501 } }));
    return { room: code, game: await game };
  });
}

/** A JPEG of a drawn board, with `text` on it. */
export async function drawnPicture(page: Page, text: string, side = 480): Promise<Uint8Array> {
  const bytes = await page.evaluate(
    async ([label, size]) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const c = canvas.getContext("2d")!;
      c.fillStyle = "#4b3c30";
      c.fillRect(0, 0, size, size);
      for (const [r, colour] of [
        [0.45, "#111"],
        [0.3, "#e8dcc0"],
        [0.19, "#b8332a"],
        [0.17, "#e8dcc0"],
        [0.03, "#2a8a52"],
      ] as const) {
        c.beginPath();
        c.arc(size / 2, size / 2, r * size, 0, 7);
        c.fillStyle = colour;
        c.fill();
      }
      c.fillStyle = "#fff";
      c.font = `${size / 12}px sans-serif`;
      c.fillText(label, size / 20, size / 10);
      const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.9));
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [text, side] as const,
  );
  return Uint8Array.from(bytes);
}

let nth = 0;
/** The same picture with something changed near its end, because the server stores one that it knows only once. */
function another(jpeg: Uint8Array): Uint8Array {
  const out = Uint8Array.from(jpeg);
  nth++;
  for (let i = out.length - 100, digits = nth; digits > 0; i--) {
    // Next to an ff it would be a marker.
    if ([i - 1, i, i + 1].some((n) => out[n] === 0xff)) continue;
    out[i] = 1 + (digits % 250);
    digits = Math.floor(digits / 250);
  }
  return out;
}

/** A small part of a camera log. */
export async function sendLog(
  key: string,
  { room, game }: { room: string; game: string },
  kind?: BoardPhone,
): Promise<number> {
  const at = Date.now();
  const lines = [
    { t: at - 2000, type: "start", format: 2 },
    ...(kind ? [{ t: at - 1500, type: "device", ...kind }] : []),
    { t: at - 1000, type: "frame", ms: 90, board: true, tips: [] },
  ];
  const info = { room, game, age: 0, at, deletes: await numberOf(key) };
  const res = await fetch(`${TRAINING_URL}/api/training/logs`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": TRAINING_LOG_CONTENT_TYPE },
    body: packLog(info, new TextEncoder().encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""))),
  });
  return res.status;
}

export interface Sent {
  turn?: number;
  why?: TrainingReason;
  /** Hours ago. */
  hours?: number;
  /** The board wasn't found, so it is the whole middle of the camera's view. */
  whole?: boolean;
}

export async function sendPicture(
  key: string,
  { room, game }: { room: string; game: string },
  jpeg: Uint8Array,
  { turn = 0, why = "dart", hours = 0, whole = why === "no-board" }: Sent = {},
): Promise<number> {
  const board = [
    [240, 60],
    [240, 420],
    [60, 240],
    [420, 240],
  ].map(([x, y]) => ({ x: x!, y: y!, confidence: 0.9 }));
  const info = {
    ...{ room, game, turn, why, age: Math.round(hours * 3_600_000) },
    ...{ board: whole ? null : board, tips: [], deletes: await numberOf(key), moved: false },
  };
  const res = await fetch(`${TRAINING_URL}/api/training/pictures`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-knurl-picture" },
    body: packPicture({ ...info, model: "knurl-darts-0.1.0.onnx", app: "e2e" }, another(jpeg)),
  });
  return res.status;
}
