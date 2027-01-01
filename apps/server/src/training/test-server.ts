import {
  packPicture,
  TOLD_HEADER,
  toldHeader,
  TRAINING_CONTENT_TYPE,
  type Told,
  type TrainingPicture,
} from "@knurl/protocol/training";
import { packLog, TRAINING_LOG_CONTENT_TYPE, type TrainingLog } from "@knurl/protocol/training-log";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { afterEach, expect } from "vitest";
import { buildApp } from "../app";
import { Store } from "../store";
import { fakeJpeg } from "./fake-jpeg";
import type { DiskSpace, TrainingOptions } from "./training-store";

/** A server that takes training pictures and camera logs, for tests. */

export const CODE = "a-Long-Random-Code-4711";
export const HOUR = 3_600_000;
export const START = Date.UTC(2026, 11, 23, 19, 0, 0);

export const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

/** Reads a ZIP that isn't compressed, by its directory at the end, as a program that opens one does. */
export function unzip(file: Buffer): Map<string, Buffer> {
  const end = file.length - 22;
  expect(file.toString("latin1", end, end + 4)).toBe("PK\x05\x06");
  const out = new Map<string, Buffer>();
  let at = file.readUInt32LE(end + 16);
  for (let i = file.readUInt16LE(end + 10); i > 0; i--) {
    expect(file.toString("latin1", at, at + 4)).toBe("PK\x01\x02");
    const [crc, size, nameLength] = [
      file.readUInt32LE(at + 16),
      file.readUInt32LE(at + 24),
      file.readUInt16LE(at + 28),
    ];
    const name = file.toString("utf8", at + 46, at + 46 + nameLength);
    const local = file.readUInt32LE(at + 42);
    expect(file.toString("latin1", local, local + 4)).toBe("PK\x03\x04");
    const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(from, from + size);
    expect(crc32(data), name).toBe(crc);
    out.set(name, data);
    at += 46 + nameLength;
  }
  expect(at).toBe(end);
  return out;
}

export type Darts = { segment: string; auto?: true }[];
export const darts = (all: Darts) => all.map((d) => d.segment + (d.auto ? "*" : "")).join(" ");

interface Options {
  code?: string;
  maxBytes?: number;
  visitors?: TrainingOptions["visitors"];
  ai?: string;
  diskSpace?: () => Promise<DiskSpace>;
  minFreeBytes?: number;
  dir?: string;
  now?: number;
}

let nth = 0;
/** Every picture is another one, unless it is given. */
export const another = () => fakeJpeg(1080, 1080, { scans: [[1, 2, 3, ++nth % 251, Math.floor(nth / 251)]] });

/** A server that takes training pictures, with a room in which two games were played. */
export async function start(options: Options = {}) {
  const { code = CODE, maxBytes = 50e6, visitors, ai, diskSpace, minFreeBytes, dir, now = START } = options;
  const base = dir ?? mkdtempSync(join(tmpdir(), "knurl-training-"));
  if (!dir) cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  const clock = { now };
  const started = performance.now();
  const store = new Store(join(base, "knurl.db"), () => clock.now);
  const app = await buildApp({
    store,
    now: () => clock.now,
    // That clock, but running: otherwise the room's budget for messages would never fill up again.
    hub: { now: () => clock.now + performance.now() - started },
    training: {
      dir: join(base, "training"),
      code: code || undefined,
      maxBytes,
      ...{ visitors, ai },
      ...(minFreeBytes && { minFreeBytes }),
      diskSpace: diskSpace ?? (() => Promise.resolve({ free: 100e9, total: 200e9 })),
    },
  });
  await app.ready();
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    await app.close();
    store.close();
  };
  cleanup.push(stop);
  if (!store.roomExists("ROOM22")) {
    for (const room of ["ROOM22", "OTHER2"]) store.createRoom(room);
    const config = {
      kind: "x01",
      players: ["Annemarie", "Bob"],
      startScore: 501,
      inMode: "straight",
      outMode: "double",
    };
    const log = { config: { ...config, legs: 1 }, turns: [[]] } as unknown as Parameters<Store["startGame"]>[2];
    // The middle turn is the computer's.
    const computer = { players: ["Annemarie", "Computer"], computer: { player: 1, average: 40 } };
    const turns = [[{ segment: "S20" }], [{ segment: "S5" }], []];
    store.startGame("ROOM22", "g_computer", { config: { ...log.config, ...computer }, turns } as typeof log, null);
    for (const [id, room] of [
      ["g_first", "ROOM22"],
      ["g_second", "ROOM22"],
      ["g_other", "OTHER2"],
    ] as const)
      store.startGame(room, id, log, null);
  }
  const ask = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    auth?: string,
    body?: object,
    address?: string,
  ) =>
    app.inject({
      method,
      url: `/api/training${path}`,
      headers: { ...(auth && { authorization: auth }), ...(address && { "x-forwarded-for": address }) },
      ...(body && { payload: body }),
    });
  const owner = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: object) =>
    ask(method, path, `Code ${code}`, body);
  /** Turns a phone on with a link, as its user does. */
  const addPhoneByLink = async (allows = false) => {
    const { token } = (await owner("POST", "/link")).json<{ token: string }>();
    const key = randomBytes(32).toString("base64url");
    const { id, deletes } = (await ask("POST", "/phones/link", `Link ${token}`, { key, allows })).json<{
      id: number;
      deletes: number;
    }>();
    return { id, key, deletes };
  };
  const addPhone = async () => (await owner("POST", "/phones")).json<{ id: number; key: string; deletes: number }>();
  const point = { x: 540, y: 200, confidence: 0.9 };
  /** What a phone asks to send a picture. */
  const packed = async (key: string, info: Partial<TrainingPicture> = {}, jpeg: Uint8Array = another()) => {
    // A phone that has heard of every delete, unless something else is given.
    const deletes = info.deletes ?? (await ask("GET", "/phone", `Bearer ${key}`)).json<{ deletes?: number }>().deletes;
    const all: TrainingPicture = {
      deletes: deletes ?? 0,
      ...{
        room: "ROOM22",
        game: "g_first",
        turn: 0,
        why: "dart" as const,
        // A phone says that of each dart it counted, unless saving began in the middle of the visit.
        ...((info.why ?? "dart") === "dart" && !("dart" in info) && { dart: 1 }),
        age: 0,
        board: [point, point, point, point],
      },
      ...{ tips: [], moved: false, model: "knurl-darts-0.1.0.onnx", app: "abc1234", ...info },
    };
    return {
      method: "POST" as const,
      url: "/api/training/pictures",
      headers: { authorization: `Bearer ${key}`, "content-type": TRAINING_CONTENT_TYPE },
      payload: Buffer.from(packPicture(all, jpeg)),
    };
  };
  /** With `half`, the second half of it is only sent after that. */
  const send = async (
    key: string,
    info?: Partial<TrainingPicture>,
    jpeg?: Uint8Array,
    half?: () => Promise<unknown>,
    told?: Told,
  ) => {
    const { payload: body, ...asked } = await packed(key, info, jpeg);
    if (told) Object.assign(asked.headers, { [TOLD_HEADER]: toldHeader(told) });
    async function* parts() {
      yield body.subarray(0, body.length / 2);
      await half!();
      yield body.subarray(body.length / 2);
    }
    return app.inject({ ...asked, payload: half ? Readable.from(parts()) : body });
  };
  /** Lines of a camera log, of a phone whose clock runs like the server's. */
  const sendLog = async (key: string, lines: object[], info: Partial<TrainingLog> = {}, told?: Told) => {
    const deletes = info.deletes ?? (await ask("GET", "/phone", `Bearer ${key}`)).json<{ deletes?: number }>().deletes;
    const about = { room: "ROOM22", game: "g_first", age: 0, at: clock.now, deletes: deletes ?? 0, ...info };
    return app.inject({
      method: "POST",
      url: "/api/training/logs",
      headers: {
        ...{ authorization: `Bearer ${key}`, "content-type": TRAINING_LOG_CONTENT_TYPE },
        ...(told && { [TOLD_HEADER]: toldHeader(told) }),
      },
      payload: Buffer.from(packLog(about, Buffer.from(lines.map((l) => JSON.stringify(l) + "\n").join("")))),
    });
  };
  interface Overview {
    used: number;
    max: number;
    storage: string;
    disk: { free: number; total: number; neededFree: number };
    evenings: {
      id: string;
      pictures: number;
      bytes: number;
      logs: { phone: number; bytes: number }[];
      phones: number[];
      testPhones: number[];
      testOnly: boolean;
      test: boolean;
      going: boolean;
      from: number;
      downloaded: "yes" | "changed" | "no";
    }[];
    phones: {
      id: number;
      pictures: number;
      on: boolean;
      lastLog: number | null;
      link: boolean;
      allows: boolean;
      testOnly: boolean;
    }[];
    link: { until: number; tries: boolean } | null;
  }
  const files = () => ["pictures", "logs"].flatMap((f) => readdirSync(join(base, "training", f)).sort());
  return {
    ...{ app, store, base, clock, ask, owner, addPhone, addPhoneByLink, packed, send, sendLog, stop, files },
    /** What is in a download: of one evening, or of everything. */
    unzipped: async (evening?: string) => {
      const { url } = (await owner("POST", evening ? `/evenings/${evening}/download` : "/download")).json<{
        url: string;
      }>();
      return unzip((await app.inject({ url })).rawPayload);
    },
    overview: async () => (await owner("GET", "/")).json<Overview>(),
    /** The visits in a download of everything: the darts, `complete` and `check`. */
    download: async () => {
      const { url } = (await owner("POST", "/download")).json<{ url: string }>();
      const files = [...unzip((await app.inject({ url })).rawPayload)];
      const visits = files.filter(([name]) => name.endsWith("visits.jsonl")).map(([, data]) => data.toString());
      return visits
        .flatMap((text) => text.trim().split("\n"))
        .map((line) => JSON.parse(line) as { darts: Darts; complete: boolean; check: boolean })
        .map((v) => [darts(v.darts), v.complete, v.check]);
    },
    rows: () => {
      const db = new DatabaseSync(join(base, "training", "training.db"));
      const rows = db.prepare("SELECT * FROM pictures ORDER BY rowid").all() as Record<string, unknown>[];
      db.close();
      return rows;
    },
  };
}

/** All that is on the disk about training pictures. */
export const allFiles = (base: string) =>
  readdirSync(join(base, "training"), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), "latin1"))
    .join("\n");
