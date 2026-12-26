import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { packPicture, TRAINING_CONTENT_TYPE, type TrainingPicture } from "@knurl/protocol/training";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app";
import { Store } from "../store";
import { fakeJpeg, segment } from "./fake-jpeg";
import { TrainingStore, type DiskSpace } from "./training-store";

const CODE = "a-Long-Random-Code-4711";
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 23, 19, 0, 0);

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

/** Reads a ZIP that isn't compressed, by its directory at the end, as a program that opens one does. */
function unzip(file: Buffer): Map<string, Buffer> {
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

type Darts = { segment: string; auto?: true }[];
const darts = (all: Darts) => all.map((d) => d.segment + (d.auto ? "*" : "")).join(" ");

interface Options {
  code?: string;
  maxBytes?: number;
  diskSpace?: () => Promise<DiskSpace>;
  minFreeBytes?: number;
  dir?: string;
  now?: number;
}

let nth = 0;
/** Every picture is another one, unless it is given. */
const another = () => fakeJpeg(1080, 1080, { scans: [[1, 2, 3, ++nth % 251, Math.floor(nth / 251)]] });

/** A server that takes training pictures, with a room in which two games were played. */
async function start({ code = CODE, maxBytes = 50e6, diskSpace, minFreeBytes, dir, now = START }: Options = {}) {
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
  const addPhone = async () => (await owner("POST", "/phones")).json<{ id: number; key: string; deletes: number }>();
  const point = { x: 540, y: 200, confidence: 0.9 };
  /** With `half`, the second half of it is only sent after that. */
  const send = async (
    key: string,
    info: Partial<TrainingPicture> = {},
    jpeg: Uint8Array = another(),
    half?: () => Promise<unknown>,
  ) => {
    // A phone that has heard of every delete, unless something else is given.
    const deletes = info.deletes ?? (await ask("GET", "/phone", `Bearer ${key}`)).json<{ deletes?: number }>().deletes;
    const all: TrainingPicture = {
      deletes: deletes ?? 0,
      ...{
        room: "ROOM22",
        game: "g_first",
        turn: 0,
        why: "dart" as const,
        age: 0,
        board: [point, point, point, point],
      },
      ...{ tips: [], moved: false, model: "knurl-darts-0.1.0.onnx", app: "abc1234", ...info },
    };
    const body = Buffer.from(packPicture(all, jpeg));
    async function* parts() {
      yield body.subarray(0, body.length / 2);
      await half!();
      yield body.subarray(body.length / 2);
    }
    return app.inject({
      method: "POST",
      url: "/api/training/pictures",
      headers: { authorization: `Bearer ${key}`, "content-type": TRAINING_CONTENT_TYPE },
      payload: half ? Readable.from(parts()) : body,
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
      phones: number[];
      testOnly: boolean;
      test: boolean;
      going: boolean;
      from: number;
      downloaded: "yes" | "changed" | "no";
    }[];
    phones: { id: number; pictures: number; on: boolean }[];
  }
  const files = () => readdirSync(join(base, "training", "pictures")).sort();
  return {
    ...{ app, base, clock, ask, owner, addPhone, send, stop, files },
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
const allFiles = (base: string) =>
  readdirSync(join(base, "training"), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), "latin1"))
    .join("\n");

it("doesn't exist on a server without a code", async () => {
  const s = await start({ code: "" });
  for (const [method, path] of [
    ["GET", "/"],
    ["GET", "/phone"],
    ["POST", "/phones"],
    ["POST", "/pictures"],
    ["DELETE", "/pictures"],
  ] as const)
    expect((await s.ask(method, path, `Code ${CODE}`)).statusCode, path).toBe(404);
  expect(existsSync(join(s.base, "training"))).toBe(false);
});

it("doesn't keep the server from starting when its folder can't be used", async () => {
  const base = mkdtempSync(join(tmpdir(), "knurl-training-"));
  cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  // A file where the folder should be.
  writeFileSync(join(base, "training"), "");
  const s = await start({ dir: base });
  expect((await s.app.inject({ url: "/healthz" })).statusCode).toBe(200);
  expect((await s.owner("GET", "/")).statusCode).toBe(404);
});

it("refuses to start with its folder where everyone can read it", async () => {
  const base = mkdtempSync(join(tmpdir(), "knurl-training-"));
  cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  const training = { dir: join(base, "public", "training"), code: CODE, maxBytes: 1e6 };
  const store = new Store(":memory:");
  await expect(buildApp({ store, publicDir: join(base, "public"), training })).rejects.toThrow("public folder");
  store.close();
});

describe("who may do what", () => {
  it("lets a phone in with the code; its own key only sends pictures and deletes that phone's", async () => {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    expect((await s.send(a.key)).statusCode).toBe(201);
    expect((await s.send(b.key)).statusCode).toBe(201);
    expect((await s.ask("GET", "/phone", `Bearer ${a.key}`)).json()).toEqual({
      ...{ id: a.id, pictures: 1, deletes: a.deletes, storage: "ok" },
    });
    for (const auth of [undefined, `Bearer ${a.key}`, `Code ${a.key}`, `Bearer ${CODE}`, "Code", CODE]) {
      for (const [method, path] of [
        ["GET", "/"],
        ["POST", "/phones"],
        ["DELETE", "/pictures"],
        ["DELETE", `/phones/${b.id}`],
      ] as const)
        expect((await s.ask(method, path, auth, undefined, `203.0.113.${s.clock.now++ % 250}`)).statusCode).toBe(401);
    }
    for (const auth of [undefined, `Code ${CODE}`, `Bearer ${CODE}`, "Bearer x"])
      expect((await s.ask("DELETE", "/phone/pictures", auth)).statusCode).toBe(401);
    expect((await s.ask("DELETE", "/phone/pictures", `Bearer ${a.key}`)).json()).toEqual({
      ...{ deleted: 1, deletes: expect.any(Number) as number },
    });
    expect((await s.overview()).phones.map((p) => p.pictures)).toEqual([0, 1]);
  });

  it("stops a phone that was removed, that left by itself, or that came in with an older code", async () => {
    const s = await start();
    const phones = [await s.addPhone(), await s.addPhone(), await s.addPhone()] as const;
    for (const p of phones) expect((await s.send(p.key)).statusCode).toBe(201);
    expect((await s.owner("DELETE", `/phones/${phones[0].id}`)).statusCode).toBe(204);
    expect((await s.ask("DELETE", "/phone", `Bearer ${phones[1].key}`)).statusCode).toBe(204);
    expect(await Promise.all(phones.map(async (p) => (await s.send(p.key)).statusCode))).toEqual([401, 401, 201]);
    // Their pictures stay.
    expect((await s.overview()).phones.map((p) => [p.on, p.pictures])).toEqual([
      [false, 1],
      [false, 1],
      [true, 2],
    ]);
    await s.stop();
    const same = await start({ dir: s.base });
    expect((await same.send(phones[2].key)).statusCode).toBe(201);
    await same.stop();
    const other = await start({ dir: s.base, code: "Another-Long-Random-Code" });
    expect((await other.send(phones[2].key)).statusCode).toBe(401);
    expect((await other.overview()).evenings[0]!.pictures).toBe(5);
    expect((await other.ask("GET", "/", `Code ${CODE}`)).statusCode).toBe(401);
  });

  it("allows 5 wrong codes a minute per address, and then refuses the right one too", async () => {
    const s = await start();
    const guess = async (code: string, address = "203.0.113.9") =>
      (await s.ask("GET", "/", `Code ${code}`, undefined, address)).statusCode;
    for (let i = 0; i < 5; i++) expect(await guess(`wrong-${i}`)).toBe(401);
    expect([await guess("wrong"), await guess(CODE)]).toEqual([429, 429]);
    // Someone else's guesses don't keep the owner out.
    expect(await guess(CODE, "203.0.113.10")).toBe(200);
    // Nor do they stop the phones behind that address.
    const { key } = await s.addPhone();
    const phone = await s.ask("GET", "/phone", `Bearer ${key}`, undefined, "203.0.113.9");
    expect(phone.statusCode).toBe(200);
    s.clock.now += 60_000;
    expect(await guess(CODE)).toBe(200);
  });

  it("never lets a browser or a proxy keep an answer", async () => {
    const s = await start();
    for (const res of [await s.owner("GET", "/"), await s.ask("GET", "/"), await s.owner("POST", "/phones")])
      expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("what is stored", () => {
  it("keeps the picture without its hidden data, and what the camera saw", async () => {
    const s = await start();
    const { id, key } = await s.addPhone();
    const tips = [{ x: 500, y: 300, segment: "T20", confidence: 0.91 }] as TrainingPicture["tips"];
    const hidden = fakeJpeg(1000, 900, { extra: [segment(0xe1, "Exif 52.37N")], after: "more" });
    expect((await s.send(key, { turn: 7, dart: 2, tips, age: 90_500 }, hidden)).statusCode).toBe(201);
    const [row] = s.rows();
    expect(row).toMatchObject({ phone: id, game: 1, turn: 7, dart: 2, why: "dart", width: 1000, height: 900 });
    expect(row!.taken_at).toBe(START - 91_000);
    expect(JSON.parse(String(row!.seen))).toMatchObject({ tips, moved: false, model: "knurl-darts-0.1.0.onnx" });
    expect(s.files()).toEqual([`${String(row!.id)}.jpg`]);
    expect(readFileSync(join(s.base, "training", "pictures", s.files()[0]!))).toEqual(fakeJpeg(1000, 900));
  });

  it("gives both phones the same evening and game, and a game or an evening of its own when it is one", async () => {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    await s.send(a.key);
    await s.send(b.key);
    s.clock.now += 2 * HOUR;
    await s.send(b.key, { game: "g_second" });
    await s.send(a.key, { game: "g_first", turn: 9 });
    await s.send(a.key, { room: "OTHER2", game: "g_other" });
    s.clock.now += 6 * HOUR + 1000;
    await s.send(a.key, { game: "g_second" });
    // Was offline all evening, and sends it now.
    await s.send(b.key, { game: "g_first", turn: 3, age: 8 * HOUR });
    const rows = s.rows().map((r) => [r.evening, r.game]);
    const evening = rows[0]![0];
    expect(rows.slice(0, 4)).toEqual([1, 1, 2, 1].map((game) => [evening, game]));
    expect(rows[6]).toEqual([evening, 1]);
    expect(new Set(rows.map(([e]) => e)).size).toBe(3);
    expect((await s.overview()).evenings.map((e) => [e.pictures, e.phones.length, e.going])).toEqual([
      [1, 1, true],
      [1, 1, false],
      [5, 2, false],
    ]);
  });

  it("holds no name, room code or game id two days later, in any file", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    for (let i = 0; i < 20; i++) {
      await s.send(key, { turn: i });
      s.clock.now += 1000;
    }
    await s.send(key, { game: "g_second" });
    const everything = () => allFiles(s.base);
    for (const never of ["Annemarie", key, CODE, "127.0.0.1"]) expect(everything()).not.toContain(never);
    await s.stop();
    // Until then it has to know them, so that a phone can send later and corrections are found.
    const before = await start({ dir: s.base, now: s.clock.now + 47 * HOUR });
    for (const known of ["ROOM22", "g_first", "g_second"]) expect(everything()).toContain(known);
    await before.stop();
    const after = await start({ dir: s.base, now: s.clock.now + 49 * HOUR });
    for (const gone of ["ROOM22", "g_first", "g_second"]) expect(everything()).not.toContain(gone);
    const { evenings } = await after.overview();
    expect(evenings.map((e) => e.pictures)).toEqual([21]);
    expect(new Set(after.rows().map((r) => r.game))).toEqual(new Set([1, 2]));
  });

  it("also forgets the room and the games when the code was taken away, at the start and every hour", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    await s.send(key);
    await s.stop();
    const known = ["ROOM22", "g_first"];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    cleanup.push(() => void vi.useRealTimers());
    const off = await start({ dir: s.base, code: "", now: START + 47 * HOUR });
    for (const [method, path, auth] of [
      ["GET", "/", `Code ${CODE}`],
      ["GET", "/phone", `Bearer ${key}`],
      ["DELETE", "/pictures", `Code ${CODE}`],
    ] as const)
      expect((await off.ask(method, path, auth)).statusCode).toBe(404);
    expect((await off.send(key)).statusCode).toBe(404);
    for (const id of known) expect(allFiles(s.base)).toContain(id);
    off.clock.now += 2 * HOUR;
    vi.advanceTimersByTime(HOUR);
    for (const id of known) expect(allFiles(s.base)).not.toContain(id);
    await off.stop();
    // The picture and the phone are still there when the code is back.
    const on = await start({ dir: s.base, now: START + 50 * HOUR });
    expect((await on.overview()).evenings.map((e) => e.pictures)).toEqual([1]);
    expect((await on.send(key)).statusCode).toBe(201);
    await on.stop();
    const later = await start({ dir: s.base, code: "", now: START + 100 * HOUR });
    for (const id of known) expect(allFiles(s.base)).not.toContain(id);
    await later.stop();
  });

  it("doesn't tell a phone where things are on the server when that fails", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    rmSync(join(s.base, "training", "pictures"), { recursive: true });
    const res = await s.send(key);
    expect([res.statusCode, res.json()]).toEqual([500, { error: "The server couldn't do that" }]);
  });

  it("takes none of a turn of the computer: its darts aren't in the board", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    const code = async (turn: number) => (await s.send(key, { game: "g_computer", turn })).statusCode;
    expect([await code(0), await code(1), await code(2)]).toEqual([201, 410, 201]);
    expect(s.files()).toHaveLength(2);
  });

  it("takes only a whole picture that belongs to a game of that room, and nothing extra", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    const code = async (info: object, jpeg?: Uint8Array) => (await s.send(key, info, jpeg)).statusCode;
    expect(await code({ player: "Ann" })).toBe(400);
    expect(await code({}, fakeJpeg(1081, 500))).toBe(400);
    expect(await code({}, fakeJpeg(800, 800).subarray(0, 100))).toBe(400);
    expect(await code({}, Buffer.from("<html>"))).toBe(400);
    expect(await code({ game: "g_other" })).toBe(410);
    expect(await code({ game: "g_nope" })).toBe(410);
    expect(await code({ room: "NOROOM" })).toBe(410);
    expect(await code({ age: 49 * HOUR })).toBe(410);
    s.clock.now += 60_000;
    expect(await code({}, Buffer.concat([fakeJpeg(800, 800), Buffer.alloc(1_500_000)]))).toBe(413);
    expect(s.files()).toEqual([]);
    expect((await s.overview()).evenings).toEqual([]);
  });

  it("allows a phone 30 pictures a minute and 1,500 a day", async () => {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    for (let i = 0; i < 30; i++) expect((await s.send(a.key)).statusCode).toBe(201);
    const refused = await s.send(a.key);
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeLessThanOrEqual(60);
    expect((await s.send(b.key)).statusCode).toBe(201);
    for (let i = 30; i < 1500; i++) {
      if (i % 30 === 0) s.clock.now += 60_000;
      expect((await s.send(a.key)).statusCode).toBe(201);
    }
    s.clock.now += 60_000;
    expect((await s.send(a.key)).statusCode).toBe(429);
    s.clock.now += 24 * HOUR;
    expect((await s.send(a.key)).statusCode).toBe(201);
  }, 60_000);
});

describe("room on the disk", () => {
  const picture = (bytes: number, nth = 0) =>
    fakeJpeg(1080, 1080, { scans: [[nth, ...Array<number>(bytes - 1).fill(7)]] });
  const onDisk = (base: string) => {
    const dir = join(base, "training", "pictures");
    return readdirSync(dir).reduce((sum, f) => sum + readFileSync(join(dir, f)).length, 0);
  };

  it("never goes over the maximum, also with many pictures at once, and takes more after a delete", async () => {
    const maxBytes = 2_000_000;
    const s = await start({ maxBytes });
    const phones = await Promise.all(Array.from({ length: 4 }, () => s.addPhone()));
    const codes = await Promise.all(
      Array.from(
        { length: 40 },
        async (_, i) => (await s.send(phones[i % 4]!.key, {}, picture(150_000, i))).statusCode,
      ),
    );
    const saved = codes.filter((c) => c === 201).length;
    expect(new Set(codes)).toEqual(new Set([201, 507]));
    expect(saved).toBeGreaterThanOrEqual(11);
    expect(onDisk(s.base)).toBe(saved * picture(150_000).length);
    const { used, max, storage } = await s.overview();
    expect(used).toBeLessThanOrEqual(maxBytes);
    expect([max, storage]).toEqual([maxBytes, "full"]);
    const refused = await s.send(phones[0]!.key, {}, picture(150_000));
    expect(refused.json()).toMatchObject({ storage: "full" });
    // Nothing was deleted to make room.
    expect((await s.overview()).evenings[0]!.pictures).toBe(saved);
    await s.owner("DELETE", `/phones/${phones[0]!.id}/pictures`);
    expect((await s.send(phones[1]!.key, {}, picture(150_000, 99))).statusCode).toBe(201);
  });

  it("stops when the disk itself is nearly full, however little it uses", async () => {
    const disk = { free: 100e9, total: 200e9 };
    const s = await start({ diskSpace: () => Promise.resolve(disk) });
    const { key } = await s.addPhone();
    expect((await s.send(key)).statusCode).toBe(201);
    for (const [free, total] of [
      [4.9e9, 20e9],
      [19e9, 200e9],
    ] as const) {
      Object.assign(disk, { free, total });
      expect((await s.send(key)).json()).toMatchObject({ storage: "disk-full" });
      expect((await s.overview()).storage).toBe("disk-full");
    }
    Object.assign(disk, { free: 5.1e9, total: 20e9 });
    expect((await s.send(key)).statusCode).toBe(201);
    expect(s.files()).toHaveLength(2);
  });

  it("cleans up after a crash, and counts again", async () => {
    const s = await start();
    const { key } = await s.addPhone();
    for (let i = 0; i < 4; i++) await s.send(key, { turn: i });
    const { used } = await s.overview();
    await s.stop();
    const dir = join(s.base, "training", "pictures");
    const [gone, cut, ...fine] = s.files();
    rmSync(join(dir, gone!));
    writeFileSync(join(dir, cut!), "half");
    writeFileSync(join(dir, "0123.part"), "half");
    writeFileSync(join(dir, "ffff.jpg"), "without a row");
    const again = await start({ dir: s.base });
    expect(again.files()).toEqual(fine);
    const now = await again.overview();
    expect(now.evenings[0]!.pictures).toBe(2);
    expect(now.used).toBeLessThan(used);
    expect((await again.send(key)).statusCode).toBe(201);
  });
});

describe("deleting", () => {
  /** Two evenings with two phones; two pictures of each phone in each. */
  async function filled() {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    for (let evening = 0; evening < 2; evening++) {
      for (const p of [a, b, a, b]) await s.send(p.key);
      s.clock.now += 12 * HOUR;
    }
    const { evenings } = await s.overview();
    const counts = async () => {
      const o = await s.overview();
      expect(s.files()).toHaveLength(o.phones.reduce((sum, p) => sum + p.pictures, 0));
      return { evenings: o.evenings.map((e) => e.pictures), phones: o.phones.map((p) => p.pictures) };
    };
    return { ...s, a, b, last: evenings[0]!.id, first: evenings[1]!.id, counts };
  }

  it("deletes one picture, one evening, one phone's of an evening or of all, or everything", async () => {
    const s = await filled();
    expect(await s.counts()).toEqual({ evenings: [4, 4], phones: [4, 4] });
    const id = String(s.rows()[0]!.id);
    expect((await s.owner("DELETE", `/pictures/${id}`)).json()).toEqual({ deleted: 1 });
    expect((await s.owner("DELETE", `/pictures/${id}`)).json()).toEqual({ deleted: 0 });
    expect(await s.counts()).toEqual({ evenings: [4, 3], phones: [3, 4] });
    await s.owner("DELETE", `/evenings/${s.first}?phone=${s.b.id}`);
    expect(await s.counts()).toEqual({ evenings: [4, 1], phones: [3, 2] });
    await s.owner("DELETE", `/evenings/${s.first}`);
    expect(await s.counts()).toEqual({ evenings: [4], phones: [2, 2] });
    await s.owner("DELETE", `/phones/${s.a.id}/pictures`);
    expect(await s.counts()).toEqual({ evenings: [2], phones: [0, 2] });
    await s.owner("DELETE", "/pictures");
    expect(await s.counts()).toEqual({ evenings: [], phones: [0, 0] });
    // The phones can go on, as soon as they have heard of it.
    expect((await s.send(s.a.key)).statusCode).toBe(201);
  });

  it("deletes nothing when what is asked for doesn't exist", async () => {
    const s = await filled();
    for (const path of ["/evenings/nope", `/evenings/${s.first}?phone=x`, "/phones/99/pictures", "/phones/x/pictures"])
      expect((await s.owner("DELETE", path)).json(), path).toEqual({ deleted: 0 });
    expect((await s.owner("DELETE", "/phones/99")).statusCode).toBe(404);
    expect(await s.counts()).toEqual({ evenings: [4, 4], phones: [4, 4] });
  });

  it("leaves nothing of a deleted picture in the database's files", async () => {
    const s = await filled();
    const file = () => ["", "-wal"].map((x) => join(s.base, "training", `training.db${x}`)).filter(existsSync);
    const text = () =>
      file()
        .map((f) => readFileSync(f, "latin1"))
        .join("");
    const id = String(s.rows()[0]!.id);
    expect(text()).toContain(id);
    await s.owner("DELETE", "/pictures");
    expect(text()).not.toContain(id);
    expect(text()).not.toContain("ROOM22");
  });

  it("also deletes a picture that was still being written", async () => {
    let release = () => {};
    let hold = false;
    const s = await start({
      diskSpace: async () => {
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        return { free: 100e9, total: 200e9 };
      },
    });
    const { key, deletes } = await s.addPhone();
    hold = true;
    const sending = s.send(key, { deletes });
    await expect.poll(() => release.toString()).not.toBe("() => {}");
    hold = false;
    expect((await s.ask("DELETE", "/phone/pictures", `Bearer ${key}`)).json()).toMatchObject({ deleted: 0 });
    release();
    expect((await sending).statusCode).toBe(410);
    expect(s.files()).toEqual([]);
    expect((await s.overview()).evenings).toEqual([]);
  });

  it("also deletes a picture that is halfway in, but not another phone's", async () => {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    let n = 0;
    const sent = async (meanwhile: () => Promise<{ statusCode: number }>) => {
      let deleted = 0;
      const known = (await s.ask("GET", "/phone", `Bearer ${a.key}`)).json<{ deletes: number }>().deletes;
      const res = await s.send(a.key, { deletes: known }, fakeJpeg(1080, 1080, { scans: [[++n]] }), async () => {
        deleted = (await meanwhile()).statusCode;
        // The rest takes its time.
        s.clock.now += 20_000;
      });
      expect(deleted).toBe(200);
      return res.statusCode;
    };
    expect(await sent(() => s.owner("DELETE", "/pictures"))).toBe(410);
    expect(await sent(() => s.ask("DELETE", "/phone/pictures", `Bearer ${a.key}`))).toBe(410);
    expect(s.files()).toEqual([]);
    expect(await sent(() => s.ask("DELETE", "/phone/pictures", `Bearer ${b.key}`))).toBe(201);
    // One single picture is never the one that is on its way.
    const [row] = s.rows();
    expect(await sent(() => s.owner("DELETE", `/pictures/${String(row!.id)}`))).toBe(201);
    expect(s.files()).toHaveLength(1);
  });

  /** Sends one that says it was only just made, and gives the answer and the phone's number in it. */
  const sendWith = async (on: Pick<Awaited<ReturnType<typeof start>>, "send">, key: string, deletes: number) => {
    const res = await on.send(key, { deletes, age: 0 });
    return [res.statusCode, res.json<{ deletes: number }>().deletes] as const;
  };

  it("takes nothing from before a delete, whatever the clocks say, also after a restart", async () => {
    const s = await filled();
    // Phone A's pictures. What waits on phone B is still welcome.
    await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
    const [refused, a] = await sendWith(s, s.a.key, s.a.deletes);
    expect(refused).toBe(410);
    expect(await sendWith(s, s.b.key, s.b.deletes)).toEqual([201, s.b.deletes]);
    // From the answer it knows, and what it makes from then on is welcome.
    expect(await sendWith(s, s.a.key, a)).toEqual([201, a]);
    await s.owner("DELETE", `/phones/${s.b.id}/pictures`);
    expect(await sendWith(s, s.a.key, a)).toEqual([201, a]);
    const [, b] = await sendWith(s, s.b.key, s.b.deletes);
    expect(b).toBeGreaterThan(a);

    await s.owner("DELETE", "/pictures");
    await s.stop();
    const again = await start({ dir: s.base, now: s.clock.now + 30 * 24 * HOUR });
    for (const [key, old] of [
      [s.a.key, a],
      [s.b.key, b],
    ] as const) {
      const [code, now] = await sendWith(again, key, old);
      expect(code).toBe(410);
      expect(now).toBeGreaterThan(b);
      expect(again.files()).toEqual([]);
      expect(await sendWith(again, key, now)).toEqual([201, now]);
      await again.owner("DELETE", "/pictures");
    }
  });

  it("takes nothing with a number that the phone doesn't have, also not a higher one", async () => {
    const s = await filled();
    for (const wrong of [0, 999]) expect((await sendWith(s, s.a.key, wrong))[0]).toBe(410);
    await s.owner("DELETE", "/pictures");
    for (const wrong of [0, 999]) expect((await sendWith(s, s.a.key, wrong))[0]).toBe(410);
    // Phone B's number, which is a good one, but not for this phone.
    const other = await s.addPhone();
    expect((await sendWith(s, s.a.key, other.deletes))[0]).toBe(410);
    expect(s.files()).toEqual([]);
  });

  it("gives a phone that comes back another number, so that what waited on it stays away", async () => {
    const s = await filled();
    await s.owner("DELETE", "/pictures");
    const [, old] = await sendWith(s, s.a.key, s.a.deletes);
    // Removed and added again.
    await s.owner("DELETE", `/phones/${s.a.id}`);
    const back = await s.addPhone();
    for (const n of [0, s.a.deletes, old]) expect((await sendWith(s, back.key, n))[0], String(n)).toBe(410);
    expect(await sendWith(s, back.key, back.deletes)).toEqual([201, back.deletes]);
    await s.owner("DELETE", "/pictures");
    await s.stop();
    // Another code: every phone has to be added again.
    const other = await start({ dir: s.base, code: "Another-Long-Random-Code" });
    const later = await other.addPhone();
    for (const n of [0, s.a.deletes, s.b.deletes, old, back.deletes])
      expect((await sendWith(other, later.key, n))[0], String(n)).toBe(410);
    expect(other.files()).toEqual([]);
    expect((await sendWith(other, later.key, later.deletes))[0]).toBe(201);
  });

  it("never takes back a picture that it had, however it was deleted and whatever the phone says about it", async () => {
    for (const how of ["one", "evening", "phone", "everything"] as const) {
      const s = await start();
      const { id, key } = await s.addPhone();
      const person = fakeJpeg(1000, 1000);
      expect((await s.send(key, { turn: 2 }, person)).statusCode).toBe(201);
      // The phone never heard that it arrived, and its clock was set. It is stored once.
      expect((await s.send(key, { turn: 2, age: 2 * HOUR }, person)).statusCode).toBe(201);
      expect(s.files()).toHaveLength(1);
      const [evening] = (await s.overview()).evenings;
      const path = {
        one: `/pictures/${String(s.rows()[0]!.id)}`,
        evening: `/evenings/${evening!.id}`,
        phone: `/phones/${id}/pictures`,
        everything: "/pictures",
      }[how];
      expect((await s.owner("DELETE", path)).json(), how).toEqual({ deleted: 1 });
      const back = async (on: Pick<typeof s, "send">, more: Partial<TrainingPicture>) =>
        (await on.send(key, { turn: 2, ...more }, person)).statusCode;
      // Another version of the app, another turn or game, another age.
      for (const more of [{}, { app: "newer" }, { turn: 9 }, { game: "g_second" }, { age: HOUR }])
        expect(await back(s, more), `${how} ${JSON.stringify(more)}`).toBe(410);
      await s.stop();
      const later = await start({ dir: s.base, now: s.clock.now + 364 * 24 * HOUR });
      expect(await back(later, { age: HOUR }), how).toBe(410);
      expect((await later.send(key)).statusCode).toBe(201);
      await later.stop();
      const db = new DatabaseSync(join(s.base, "training", "training.db"));
      const prints = () => db.prepare("SELECT * FROM deleted_prints").all().length;
      expect(prints()).toBe(1);
      await (await start({ dir: s.base, now: s.clock.now + 366 * 24 * HOUR })).stop();
      expect(prints()).toBe(0);
      db.close();
    }
  });

  it("refuses what is made in an evening that was deleted, and nothing of another one", async () => {
    // Yesterday from 19:00, and tonight from 7:00 on this clock, in the same room.
    const s = await filled();
    const tonight = START + 12 * HOUR;
    s.clock.now = tonight + HOUR;
    const made = async (key: string, at: number, info: Partial<TrainingPicture> = {}) =>
      (await s.send(key, { age: s.clock.now - at, ...info })).statusCode;
    await s.owner("DELETE", `/evenings/${s.first}`);
    expect(await made(s.a.key, START + 1000)).toBe(410);
    expect(await made(s.a.key, START + 5 * HOUR)).toBe(410);
    // Another room at that moment, and tonight in the same room, from before the delete.
    expect(await made(s.a.key, START + 1000, { room: "OTHER2", game: "g_other" })).toBe(201);
    expect(await made(s.a.key, s.clock.now - 5 * 60_000)).toBe(201);

    // Tonight, but only one phone's.
    await s.owner("DELETE", `/evenings/${s.last}?phone=${s.a.id}`);
    const deleted = s.clock.now;
    s.clock.now += 60_000;
    expect(await made(s.a.key, deleted - 1000)).toBe(410);
    expect(await made(s.b.key, deleted - 1000)).toBe(201);
    // The way to the server took a few seconds: it can't be told from one that was made just before.
    expect(await made(s.a.key, deleted + 5000)).toBe(410);
    expect(await made(s.a.key, deleted + 11_000)).toBe(201);
    // Again and again leaves one row for each phone, and none about what doesn't exist.
    for (let i = 0; i < 20; i++) {
      await s.owner("DELETE", `/evenings/${s.last}?phone=${s.a.id}`);
      await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
      await made(s.a.key, s.clock.now);
      s.clock.now += 60_000;
    }
    for (const path of ["/evenings/nope", "/phones/x/pictures", `/evenings/${s.last}?phone=x`, "/pictures/nope"])
      expect((await s.owner("DELETE", path)).json()).toEqual({ deleted: 0 });
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    const rows = db.prepare("SELECT phone, room FROM deleted_evenings ORDER BY at").all();
    db.close();
    expect(rows.map((r) => r.phone)).toEqual([null, s.a.id]);
    // Still welcome: none of that was about phone B, or about everything.
    expect(await made(s.b.key, s.clock.now, { deletes: s.b.deletes })).toBe(201);
    await s.owner("DELETE", "/pictures");
    expect(allFiles(s.base)).not.toContain("ROOM22");
  });

  it("marks an evening as test only, until that is changed", async () => {
    const s = await filled();
    const mark = (testOnly: unknown, id = s.first) => s.owner("PATCH", `/evenings/${id}`, { testOnly });
    expect((await mark(true)).statusCode).toBe(204);
    expect((await s.overview()).evenings.map((e) => e.testOnly)).toEqual([false, true]);
    expect((await mark(false)).statusCode).toBe(204);
    expect((await s.overview()).evenings.map((e) => e.testOnly)).toEqual([false, false]);
    expect([(await mark("yes")).statusCode, (await mark(true, "nope")).statusCode]).toEqual([400, 404]);
  });
});

/** People and cameras in a real game in the room, over the WebSocket. */
async function playing(s: Awaited<ReturnType<typeof start>>) {
  const join = async (role: "remote" | "camera") => {
    const ws = await s.app.injectWS("/ws");
    cleanup.push(() => ws.terminate());
    const states: Extract<ServerMessage, { type: "state" }>[] = [];
    const other: ServerMessage[] = [];
    ws.on("message", (data: Buffer) => {
      const m = JSON.parse(data.toString()) as ServerMessage;
      if (m.type === "state") states.push(m);
      else other.push(m);
    });
    /** Sends it and waits for the state that follows. */
    const send = async (m: ClientMessageInput) => {
      const before = states.length;
      ws.send(JSON.stringify(m));
      await expect.poll(() => states.length).toBeGreaterThan(before);
      return states.at(-1)!.game;
    };
    await send({ type: "hello", protocol: PROTOCOL_VERSION, room: "ROOM22", role });
    /** For what doesn't change the game. */
    const say = (m: ClientMessageInput) => ws.send(JSON.stringify(m));
    return Object.assign(send, { say, other, last: () => states.at(-1)?.game, leave: () => ws.terminate() });
  };
  const [remote, camera] = [await join("remote"), await join("camera")];
  const newGame = async () =>
    (await remote({ type: "game.start", config: { kind: "x01", players: ["Annemarie", "Bob"], startScore: 501 } }))!.id;
  const seen = (segment: string, x: number, y: number) =>
    camera({ type: "throw", dart: { segment, x, y }, source: "knurl-onnx" });
  const tap = (segment: string) => remote({ type: "throw", dart: { segment } });
  return { remote, camera, newGame, seen, tap, joinCamera: () => join("camera") };
}
type Playing = Awaited<ReturnType<typeof playing>>;

describe("the score beside the pictures", () => {
  /** A running game with a picture of the first dart, and both phones let in. */
  async function game() {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    const p = await playing(s);
    const id = await p.newGame();
    await p.seen("T20", 0, -102);
    expect((await s.send(a.key, { game: id })).statusCode).toBe(201);
    const visits = () => {
      const db = new DatabaseSync(join(s.base, "training", "training.db"));
      const rows = db.prepare("SELECT * FROM visits ORDER BY evening, game, turn").all() as Record<string, string>[];
      db.close();
      const show = (json: string | null) => (json === null ? null : darts(JSON.parse(json) as Darts));
      return rows.map((v) => [v.game, v.turn, show(v.darts!), show(v.camera!), v.complete]);
    };
    return { ...s, ...p, a, b, id, visits };
  }

  it("follows the cameras, and keeps what they had made of a visit when a person changes it", async () => {
    const g = await game();
    // The first picture comes after its dart, so nobody knows who entered that one.
    expect(g.visits()).toEqual([[1, 0, "T20", null, 0]]);
    await g.seen("S5", -43, -126);
    await g.camera({ type: "takeout" });
    await g.seen("S1", 40, -120);
    await g.seen("S1", 45, -110);
    expect(g.visits()).toEqual([
      [1, 0, "T20 S5 MISS*", null, 0],
      [1, 1, "S1 S1", null, 1],
    ]);
    // One it missed, and one it had wrong. The first change says what the cameras saw.
    await g.tap("T18");
    await g.remote({ type: "correct", turn: 1, index: 0, dart: { segment: "T1" } });
    expect(g.visits()[1]).toEqual([1, 1, "T1 S1 T18", "S1 S1", 1]);
    // Much later, from another device, and long after the picture was sent.
    await g.remote({ type: "takeout" });
    await g.tap("D3");
    await g.remote({ type: "correct", turn: 0, index: 1, dart: { segment: "T5" } });
    expect(g.visits()).toEqual([
      [1, 0, "T20 T5 MISS*", "T20 S5 MISS*", 0],
      [1, 1, "T1 S1 T18", "S1 S1", 1],
      [1, 2, "D3", "", 1],
    ]);
  });

  it("follows an undo, also over the end of a visit", async () => {
    const g = await game();
    await g.camera({ type: "takeout" });
    await g.seen("S1", 40, -120);
    await g.remote({ type: "undo" });
    expect(g.visits()).toEqual([
      [1, 0, "T20 MISS* MISS*", null, 0],
      [1, 1, "", "S1", 1],
    ]);
    await g.remote({ type: "undo" });
    expect(g.visits()).toEqual([
      [1, 0, "T20", "T20 MISS* MISS*", 0],
      [1, 1, "", "S1", 0],
    ]);
  });

  it("remembers that a turn was undone, so that its older pictures don't go with the new darts", async () => {
    const g = await game();
    const tips = (segment: string) => [{ x: 500, y: 300, segment, confidence: 0.9 }] as TrainingPicture["tips"];
    await g.camera({ type: "takeout" });
    await g.seen("T20", 0, -102);
    await g.send(g.a.key, { game: g.id, turn: 1, tips: tips("T20") });
    await g.remote({ type: "undo" });
    await g.remote({ type: "undo" });
    await g.remote({ type: "takeout" });
    await g.seen("S1", 40, -120);
    // Also when the camera sees exactly what is in the score now.
    await g.send(g.a.key, { game: g.id, turn: 1, tips: tips("S1") });
    expect(await g.download()).toEqual([
      ["T20 MISS* MISS*", false, true],
      ["S1", false, true],
    ]);
    // A picture of a turn in which nothing was counted.
    await g.camera({ type: "takeout" });
    await g.send(g.a.key, { game: g.id, turn: 2, tips: tips("S7") });
    await g.remote({ type: "undo" });
    await g.remote({ type: "takeout" });
    await g.seen("S7", 40, 120);
    expect((await g.download())[2]).toEqual(["S7", false, true]);
  });

  it("knows of a change that came while the first picture was being written", async () => {
    let release: (() => void) | undefined;
    let hold = false;
    const s = await start({
      diskSpace: async () => {
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        return { free: 100e9, total: 200e9 };
      },
    });
    const { key, deletes } = await s.addPhone();
    const p = await playing(s);
    const id = await p.newGame();
    await p.seen("T20", 0, -102);
    hold = true;
    const sending = s.send(key, { game: id, deletes });
    await expect.poll(() => release).toBeDefined();
    await p.remote({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" } });
    release!();
    expect((await sending).statusCode).toBe(201);
    // At once, not only when a download compares it with the game.
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    const [visit] = db.prepare("SELECT darts, complete FROM visits").all();
    db.close();
    expect([darts(JSON.parse(String(visit!.darts)) as Darts), visit!.complete]).toEqual(["S1", 0]);
    expect(await s.download()).toEqual([["S1", false, true]]);
  });

  it("finds changes that were made while there was no code, at the start and before forgetting the game", async () => {
    const g = await game();
    await g.seen("S5", -43, -126);
    await g.camera({ type: "takeout" });
    await g.seen("S1", 40, -120);
    await g.stop();
    const off = await start({ dir: g.base, code: "" });
    const p = await playing(off);
    await p.remote({ type: "correct", turn: 1, index: 0, dart: { segment: "T1" } });
    expect(g.visits()[1]).toEqual([1, 1, "S1", null, 1]);
    await off.stop();
    const on = await start({ dir: g.base });
    expect(await on.download()).toEqual([
      ["T20 S5 MISS*", false, true],
      ["T1", false, true],
    ]);
    await on.stop();
    // Without a code all the time: found when the link to the game goes.
    const again = await start({ dir: g.base, code: "" });
    const q = await playing(again);
    await q.remote({ type: "correct", turn: 1, index: 0, dart: { segment: "S18" } });
    await again.stop();
    await (await start({ dir: g.base, code: "", now: START + 49 * HOUR })).stop();
    expect(g.visits()[1]).toEqual([1, 1, "S18", null, 0]);
  });

  it("finds a change that couldn't be written down, before a download and at the next one", async () => {
    const g = await game();
    await g.camera({ type: "takeout" });
    await g.seen("S1", 40, -120);
    /** Writing down the score fails during this. */
    const failing = async (change: () => Promise<unknown>) => {
      const db = new DatabaseSync(join(g.base, "training", "training.db"));
      db.exec("CREATE TRIGGER no_visits BEFORE UPDATE ON visits BEGIN SELECT RAISE(ABORT, 'no'); END");
      await change();
      db.exec("DROP TRIGGER no_visits");
      db.close();
    };
    await failing(() => g.remote({ type: "correct", turn: 1, index: 0, dart: { segment: "T1" } }));
    expect(g.visits()[1]).toEqual([1, 1, "S1", null, 1]);
    expect((await g.download())[1]).toEqual(["T1", false, true]);

    await g.camera({ type: "takeout" });
    await g.seen("S2", 60, 90);
    await failing(() => g.remote({ type: "correct", turn: 2, index: 0, dart: { segment: "S15" } }));
    // The next change comes from a camera. That doesn't mean that nobody changed anything.
    await g.seen("S3", 0, 120);
    expect(g.visits()[2]).toEqual([1, 2, "S15 S3", null, 0]);
    // From then on it is followed again.
    await g.camera({ type: "takeout" });
    await g.seen("S4", 80, -80);
    expect(g.visits()[3]).toEqual([1, 3, "S4", null, 1]);
  });

  it("also forgets the room and the games when a score can't be compared", async () => {
    const g = await game();
    await g.stop();
    const store = new TrainingStore({
      ...{ dir: join(g.base, "training"), code: undefined, maxBytes: 1e6, now: () => START + 49 * HOUR },
      turnsOf: () => {
        throw new Error("unreadable");
      },
    });
    expect(allFiles(g.base)).toContain("ROOM22");
    expect(() => store.cleanup()).toThrow("unreadable");
    store.close();
    expect(allFiles(g.base)).not.toContain("ROOM22");
  });

  it("marks a visit when any of its pictures shows a dart that isn't in the score", async () => {
    const g = await game();
    const seen = (...segments: string[]) =>
      ({ tips: segments.map((segment) => ({ x: 500, y: 300, segment, confidence: 0.9 })) }) as Partial<TrainingPicture>;
    const send = (turn: number, tips: Partial<TrainingPicture>) => g.send(g.a.key, { game: g.id, turn, ...tips });
    await g.camera({ type: "takeout" });
    await g.seen("T20", 0, -102);
    await send(1, seen("T20"));
    await g.remote({ type: "undo" });
    await g.seen("S5", -43, -126);
    await send(1, seen("S5"));
    expect((await g.download())[1]).toEqual(["S5", true, true]);
    // Fewer darts in an earlier picture is how it should be, and twice the same dart is two darts.
    await g.camera({ type: "takeout" });
    await g.seen("S1", 40, -120);
    await send(2, seen("S1"));
    await g.seen("S1", 45, -110);
    await send(2, seen("S1", "S1"));
    expect((await g.download())[2]).toEqual(["S1 S1", true, false]);
    await g.camera({ type: "takeout" });
    await g.seen("S7", 40, 120);
    await send(3, seen("S7", "S7"));
    await send(3, seen("S7"));
    expect((await g.download())[3]).toEqual(["S7", true, true]);
  });

  it("doesn't call an evening changed when nothing was", async () => {
    const g = await game();
    await g.download();
    const downloaded = async () => (await g.overview()).evenings[0]!.downloaded;
    expect(await downloaded()).toBe("yes");
    await g.stop();
    const again = await start({ dir: g.base });
    expect((await again.overview()).evenings[0]!.downloaded).toBe("yes");
  });

  it("writes down nothing for games without pictures, and each game that has them apart", async () => {
    const g = await game();
    const second = await g.newGame();
    await g.tap("S20");
    expect(g.visits()).toHaveLength(1);
    await g.send(g.b.key, { game: second });
    await g.tap("S19");
    await g.newGame();
    await g.tap("S7");
    expect(g.visits()).toEqual([
      [1, 0, "T20", null, 0],
      [2, 0, "S20 S19", "S20", 0],
    ]);
  });

  it("goes on after a restart, and never holds up a game when it can't be written", async () => {
    const g = await game();
    await g.stop();
    const again = await start({ dir: g.base });
    const p = await playing(again);
    await p.tap("S3");
    expect(g.visits()).toEqual([[1, 0, "T20 S3", "T20", 0]]);
    const db = new DatabaseSync(join(g.base, "training", "training.db"));
    db.exec("DROP TABLE visits");
    db.close();
    const after = await p.tap("S4");
    expect(after!.turns[0]).toHaveLength(3);
  });
});

describe("a test evening", () => {
  async function evening() {
    const s = await start();
    const phone = await s.addPhone();
    const p = await playing(s);
    const idOf = (one: typeof p.camera) => one.other.find((m) => m.type === "welcome")!.clientId;
    const turn = async (on: unknown, { room = "room22", key = phone.key, by = idOf(p.camera) } = {}) =>
      (await s.ask("POST", "/test-evening", `Bearer ${key}`, { room, clientId: by, on })).statusCode;
    const members = () => p.remote.other.filter((m) => m.type === "members").at(-1)!.members;
    const isOn = () => {
      const last = p.remote.other.filter((m) => m.type === "members").at(-1)!;
      return last.testEvening === true;
    };
    const says = (pictures: boolean) =>
      p.camera.say({ type: "camera.status", status: "watching", view: "cam", ...(pictures && { pictures }) });
    let n = 0;
    /** What the server answers to a dart that the camera saw, and how many darts there are then. */
    const camera = async (segment = "T20") => {
      const op = `op${n++}`;
      p.camera.say({
        type: "throw",
        dart: { segment, x: 0, y: -102 },
        source: "knurl-onnx",
        op,
        view: { id: "cam", visit: 1, dart: n },
      });
      await expect.poll(() => p.camera.other.some((m) => m.type === "ack" && m.op === op)).toBe(true);
      return p.camera.other.find((m) => m.type === "ack" && m.op === op);
    };
    const tapOnCamera = (segment: string) => p.camera({ type: "throw", dart: { segment } });
    // The one that was already going on.
    await p.remote({ type: "game.abandon" });
    says(true);
    await expect.poll(() => members().some((m) => m.camera?.pictures)).toBe(true);
    return { ...s, ...p, p, phone, turn, idOf, members, isOn, says, camera, tapOnCamera };
  }
  const HOURS_2 = 2 * HOUR;

  it("is for a phone with a key that saves pictures in that room, and only between games", async () => {
    const s = await evening();
    expect(await s.turn(true, { key: "wrong" })).toBe(401);
    // Not in another room, as another device, or as one that isn't there.
    expect(await s.turn(true, { room: "OTHER2" })).toBe(403);
    expect(await s.turn(true, { by: s.idOf(s.remote) })).toBe(403);
    expect(await s.turn(true, { by: "c_nobody" })).toBe(403);
    expect([await s.turn("yes"), await s.turn(true, { by: 7 as unknown as string })]).toEqual([400, 400]);
    // A camera that saves nothing can't start one. It can end one that another phone started.
    const other = await s.joinCamera();
    expect(await s.turn(true, { by: s.idOf(other) })).toBe(403);
    expect(await s.turn(true)).toBe(204);
    await expect.poll(s.isOn).toBe(true);
    expect(await s.turn(false, { by: s.idOf(other) })).toBe(204);
    await expect.poll(s.isOn).toBe(false);
    // A game that only just started is one too: its first picture is in an ordinary evening.
    await s.newGame();
    expect([await s.turn(false), await s.turn(true)]).toEqual([409, 409]);
    await s.remote({ type: "game.abandon" });
    expect(await s.turn(true)).toBe(204);
  });

  it("counts nothing that a camera sees, also after a restart, and everything that people enter", async () => {
    const s = await evening();
    await s.turn(true);
    await s.newGame();
    expect(await s.camera()).toMatchObject({ result: "late" });
    const after = await s.tap("S5");
    expect(after!.turns[0]).toMatchObject([{ segment: "S5" }]);
    // One that is tapped on the camera's own page is a person's, and so is "Darts out" there. Not from a detector
    // that doesn't say who it is.
    const tapped = await s.tapOnCamera("D3");
    expect(tapped!.turns[0]).toHaveLength(2);
    s.p.camera.say({ type: "takeout", op: "plain" });
    await expect.poll(() => s.p.camera.other.at(-1)).toMatchObject({ type: "ack", op: "plain", result: "late" });
    expect((await s.tapOnCamera("S1"))!.turns).toHaveLength(1);
    expect((await s.p.camera({ type: "takeout", source: "manual" }))!.summary.turnIndex).toBe(1);
    await s.stop();

    const again = await start({ dir: s.base });
    const p = await playing(again);
    expect(p.remote.other.filter((m) => m.type === "members").at(-1)).toMatchObject({ testEvening: true });
    p.camera.say({
      type: "throw",
      dart: { segment: "T20" },
      source: "knurl-onnx",
      op: "later",
      view: { id: "c", visit: 1 },
    });
    await expect.poll(() => p.camera.other.at(-1)).toMatchObject({ type: "ack", op: "later", result: "late" });
    await p.tap("S1");
    p.camera.say({ type: "takeout", op: "out", view: { id: "c", visit: 1 } });
    await expect.poll(() => p.camera.other.at(-1)).toMatchObject({ type: "ack", op: "out", result: "late" });
    const last = await p.tap("S2");
    expect(last!.summary.turnIndex).toBe(1);
    expect(last!.turns.at(-1)).toHaveLength(2);
  });

  it("keeps its pictures in an evening of their own, for testing only", async () => {
    const s = await evening();
    const shown = async () => (await s.overview()).evenings.map((e) => [e.pictures, e.testOnly]);
    const normal = await s.newGame();
    await s.send(s.phone.key, { game: normal });
    await s.remote({ type: "game.abandon" });
    await s.turn(true);
    const test = await s.newGame();
    s.clock.now += 60_000;
    await s.send(s.phone.key, { game: test });
    expect(await shown()).toEqual([
      [1, true],
      [1, false],
    ]);
    await s.remote({ type: "game.abandon" });
    await s.turn(false);
    // Afterwards, a picture that waited still goes where its game was.
    s.clock.now += HOUR;
    const next = await s.newGame();
    await s.send(s.phone.key, { game: next });
    await s.send(s.phone.key, { game: test, age: HOUR });
    expect(await shown()).toEqual([
      [2, true],
      [2, false],
    ]);
    // It can't be used for training after all; the other one can still change.
    const [tested, first] = (await s.overview()).evenings;
    const mark = async (id: string, testOnly: boolean) =>
      (await s.owner("PATCH", `/evenings/${id}`, { testOnly })).statusCode;
    expect([tested!.test, first!.test]).toEqual([true, false]);
    expect([await mark(tested!.id, false), await mark(tested!.id, true)]).toEqual([409, 204]);
    expect([await mark(first!.id, true), await mark(first!.id, false)]).toEqual([204, 204]);
    expect(await shown()).toEqual([
      [2, true],
      [2, false],
    ]);
    // One is deleted, and what still waits for the other is welcome.
    await s.owner("DELETE", `/evenings/${first!.id}`);
    expect((await s.send(s.phone.key, { game: next, age: 60_000 })).statusCode).toBe(410);
    expect((await s.send(s.phone.key, { game: test, age: HOUR })).statusCode).toBe(201);
    // Neither the room nor the game can be read back from what is kept about it.
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    const kept = JSON.stringify([
      db.prepare("SELECT * FROM test_rooms").all(),
      db.prepare("SELECT * FROM test_games").all(),
    ]);
    db.close();
    expect(kept).not.toMatch(/ROOM22|g_/);
  });

  it("takes a total as a score, but says that it can't be tested with", async () => {
    const s = await evening();
    await s.turn(true);
    const game = await s.newGame();
    // From here on every change is written down.
    await s.send(s.phone.key, { game, why: "empty" });
    for (const segment of ["S1", "S2", "S3"]) await s.tap(segment);
    const point = { x: 500, y: 300, confidence: 0.9 };
    await s.send(s.phone.key, {
      ...{ game, why: "person" },
      tips: ["S1", "S2", "S3"].map((segment) => ({ ...point, segment })) as TrainingPicture["tips"],
    });
    await s.remote({ type: "takeout" });
    // From a remote that was opened before this version, for example.
    const after = await s.remote({ type: "visit", visit: { total: 60, darts: 3 } });
    expect(after!.turns.at(-1)).toMatchObject({ total: 60 });
    await s.send(s.phone.key, { game, turn: 1, why: "person" });
    const { url } = (await s.owner("POST", "/download")).json<{ url: string }>();
    const files = [...unzip((await s.app.inject({ url })).rawPayload)];
    const [name, visits] = files.find(([file]) => file.endsWith("visits.jsonl"))!;
    expect(name).toMatch(/^test-only\//);
    const lines = visits.toString().trim().split("\n");
    const checks = lines.map((l) => JSON.parse(l) as { turn: number; check: boolean });
    expect(checks.map((v) => [v.turn, v.check])).toEqual([
      [0, false],
      [1, true],
    ]);
  });

  it.each(["tap", "camera"] as const)("counts a dart right after it once, with the %s first", async (first) => {
    const s = await evening();
    s.says(true);
    await s.turn(true);
    const before = await s.newGame();
    // The camera has seen darts that nobody counted.
    await s.camera();
    await s.camera();
    await s.tap("S1");
    await s.remote({ type: "game.abandon" });
    await s.turn(false);
    const game = await s.newGame();
    expect(game).not.toBe(before);
    const expectAt = { game, turn: 0, darts: 0 };
    const T20 = { segment: "T20", x: 1, y: -101 } as const;
    const tap = () => s.remote.say({ type: "throw", dart: T20, id: "tap", op: "tap", expect: expectAt });
    const report = () =>
      s.p.camera.say({
        ...{ type: "throw", dart: { ...T20, x: 4 }, source: "knurl-onnx", id: "seen", op: "seen", expect: expectAt },
        view: { id: "cam", visit: 1, dart: 1 },
      });
    const settled = () => [...s.remote.other, ...s.p.camera.other];
    if (first === "tap") {
      tap();
      await expect.poll(() => s.remote.last()?.turns[0]).toHaveLength(1);
      report();
      await expect.poll(settled).toContainEqual({ type: "ack", op: "seen", result: "merged" });
    } else {
      report();
      await expect.poll(() => s.remote.last()?.turns[0]).toHaveLength(1);
      // As in any game: the remote didn't know of that dart yet, so its tap is refused, and it says so.
      tap();
      await expect
        .poll(settled)
        .toContainEqual(expect.objectContaining({ type: "error", code: "game-moved", id: "tap" }));
    }
    expect((await s.tap("S5"))!.turns[0]).toMatchObject([{ segment: "T20" }, { segment: "S5" }]);
  });

  it.each([true, false])(
    "leaves a game as it started when its last dart is taken back afterwards: a test is %s",
    async (test) => {
      const s = await evening();
      await s.turn(test);
      await s.remote({ type: "game.start", config: { kind: "x01", players: ["Sanne"], startScore: 101 } });
      for (const segment of ["T20", "S1"]) await s.tap(segment);
      expect((await s.tap("D20"))!.summary.finished).toBe(true);
      expect(await s.turn(!test)).toBe(204);
      await expect.poll(s.isOn).toBe(!test);
      // Back in the same game.
      expect((await s.remote({ type: "undo" }))!.summary.finished).toBe(false);
      await expect.poll(s.isOn).toBe(test);
      if (test) expect(await s.camera("D20")).toMatchObject({ result: "late" });
      else expect((await s.seen("S5", 80, -100))!.turns[0]).toHaveLength(3);
      // What was chosen in between is for the next game.
      await s.remote({ type: "game.abandon" });
      await expect.poll(s.isOn).toBe(!test);
      await s.newGame();
      expect(s.isOn()).toBe(!test);
    },
  );

  it("ends after two hours without a picture, but not during a game", async () => {
    const s = await evening();
    s.says(true);
    await s.turn(true);
    const game = await s.newGame();
    await s.tap("S1");
    s.clock.now += HOURS_2 - 60_000;
    await s.send(s.phone.key, { game });
    s.clock.now += HOURS_2 - 60_000;
    await s.remote({ type: "game.abandon" });
    await s.newGame();
    expect(await s.camera()).toMatchObject({ result: "late" });
    await s.tap("S1");
    // Long past it now, but people are playing.
    s.clock.now += HOUR;
    expect(await s.camera()).toMatchObject({ result: "late" });
    expect(s.isOn()).toBe(true);
    await s.remote({ type: "game.abandon" });
    await expect.poll(s.isOn).toBe(false);
    // Without a game the room hears it too, from a phone that only says that it is still there.
    await s.turn(true);
    await expect.poll(s.isOn).toBe(true);
    s.clock.now += HOURS_2;
    s.says(true);
    await expect.poll(s.isOn).toBe(false);
    await s.newGame();
    expect((await s.seen("T20", 0, -102))!.turns[0]).toHaveLength(1);
  });

  it("ends when the last phone says that it stopped saving, but not during a game", async () => {
    const s = await evening();
    await s.turn(true);
    await s.newGame();
    s.says(false);
    expect(await s.camera()).toMatchObject({ result: "late" });
    expect(s.isOn()).toBe(true);
    // Back on during the game: then it goes on after it.
    s.says(true);
    await s.remote({ type: "game.abandon" });
    expect(await s.turn(true)).toBe(204);
    expect(s.isOn()).toBe(true);
    s.says(false);
    await expect.poll(s.isOn).toBe(false);
  });

  it("ends when no phone has saved pictures for five minutes, not when one is only gone for a moment", async () => {
    const s = await evening();
    const ping = async (one = s.remote) => {
      const pongs = () => one.other.filter((m) => m.type === "pong").length;
      const before = pongs();
      one.say({ type: "ping" });
      await expect.poll(pongs).toBeGreaterThan(before);
    };
    await s.turn(true);
    s.p.camera.leave();
    await expect.poll(() => s.members().length).toBe(1);
    s.clock.now += 4 * 60_000;
    await ping();
    expect(s.isOn()).toBe(true);
    // It is back, and then it is taken home during a game.
    const back = await s.joinCamera();
    back.say({ type: "camera.status", status: "watching", view: "cam", pictures: true });
    await expect.poll(() => s.members().some((m) => m.camera?.pictures)).toBe(true);
    await s.newGame();
    back.leave();
    await expect.poll(() => s.members().length).toBe(1);
    s.clock.now += 6 * 60_000;
    await ping();
    expect(s.isOn()).toBe(true);
    await s.remote({ type: "game.abandon" });
    await expect.poll(s.isOn).toBe(false);
    // The room hears it too when nothing else happens there.
    const again = await s.joinCamera();
    again.say({ type: "camera.status", status: "watching", view: "cam", pictures: true });
    await expect.poll(() => s.members().some((m) => m.camera?.pictures)).toBe(true);
    expect(await s.turn(true, { by: s.idOf(again) })).toBe(204);
    await expect.poll(s.isOn).toBe(true);
    again.leave();
    await expect.poll(() => s.members().length).toBe(1);
    s.clock.now += 6 * 60_000;
    await ping();
    await expect.poll(s.isOn).toBe(false);
  });

  it("isn't kept going by a new game that takes the place of one that wasn't over", async () => {
    const s = await evening();
    await s.turn(true);
    await s.newGame();
    const other = await s.joinCamera();
    s.p.camera.leave();
    await expect.poll(() => s.members().length).toBe(2);
    s.clock.now += 6 * 60_000;
    await s.newGame();
    const seen = await other({ type: "throw", dart: { segment: "T20", x: 0, y: -102 }, source: "knurl-onnx" });
    expect(seen!.turns[0]).toHaveLength(1);
    await expect.poll(s.isOn).toBe(false);
  });

  it("is over for the next game when the phone came back without saving, also after everyone was gone", async () => {
    const s = await evening();
    await s.turn(true);
    s.p.camera.leave();
    await expect.poll(() => s.members().length).toBe(1);
    s.remote.leave();
    s.clock.now += 6 * 60_000;
    // Nobody in the room yet knows that it is over. A game doesn't bring it back.
    const p = await playing(s);
    p.camera.say({ type: "camera.status", status: "watching", view: "cam" });
    await p.newGame();
    expect((await p.seen("T20", 0, -102))!.turns[0]).toHaveLength(1);
  });

  it("isn't there without a code, and a database that fails never stops a game", async () => {
    const s = await evening();
    await s.turn(true);
    await s.stop();
    const without = await start({ code: "", dir: s.base });
    const p = await playing(without);
    await p.newGame();
    expect((await p.seen("T20", 0, -102))!.turns[0]).toHaveLength(1);
    await without.stop();

    const again = await start({ dir: s.base });
    const q = await playing(again);
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    db.exec("DROP TABLE test_rooms");
    db.close();
    await q.newGame();
    expect((await q.seen("T20", 0, -102))!.turns[0]).toHaveLength(1);
    const { key } = await again.addPhone();
    await q.remote({ type: "game.abandon" });
    q.camera.say({ type: "camera.status", status: "watching", pictures: true });
    const seen = () => q.remote.other.some((m) => m.type === "members" && m.members.some((x) => x.camera?.pictures));
    await expect.poll(seen).toBe(true);
    const { clientId } = q.camera.other.find((m) => m.type === "welcome")!;
    const asked = { room: "ROOM22", clientId, on: true };
    const failed = await again.ask("POST", "/test-evening", `Bearer ${key}`, asked);
    expect(failed.statusCode).toBe(500);
  });
});

describe("looking and downloading", () => {
  async function evening() {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    const p: Playing = await playing(s);
    const id = await p.newGame();
    const tip = { x: 500, y: 300, confidence: 0.9 };
    const picture = (n: number) => fakeJpeg(1000 + n, 1000);
    await p.seen("T20", 0, -102);
    await s.send(a.key, { game: id, dart: 1, tips: [{ ...tip, segment: "T20" }] }, picture(1));
    s.clock.now += 61_000;
    await p.seen("S5", -43, -126);
    await s.send(
      b.key,
      {
        game: id,
        dart: 2,
        tips: [
          { ...tip, segment: "T20" },
          { ...tip, segment: "S1" },
        ],
      },
      picture(2),
    );
    await p.camera({ type: "takeout" });
    await p.tap("D3");
    await s.send(b.key, { game: id, turn: 1, why: "person", tips: [{ ...tip, segment: "D3" }] }, picture(3));
    await s.send(a.key, { game: id, turn: 1, why: "no-board", board: null }, picture(4));
    const [e] = (await s.overview()).evenings;
    return { ...s, ...p, a, b, game: id, evening: e!.id, picture };
  }

  it("shows the pictures of an evening, and each one only with the code", async () => {
    const s = await evening();
    const list = (await s.owner("GET", `/evenings/${s.evening}`)).json<{
      phones: number[];
      pictures: { id: string; phone: number; turn: number; why: string; takenAt: number; whole: boolean }[];
    }>();
    expect(list.phones).toEqual([s.a.id, s.b.id]);
    expect(list.pictures.map((p) => [p.phone, p.turn, p.why])).toEqual([
      [s.a.id, 0, "dart"],
      [s.b.id, 0, "dart"],
      [s.b.id, 1, "person"],
      [s.a.id, 1, "no-board"],
    ]);
    expect(list.pictures.map((p) => p.whole)).toEqual([false, false, false, true]);
    // Someone changed the score while the board wasn't found: that is the whole view too.
    await s.send(s.b.key, { game: s.game, turn: 1, why: "person", board: null, tips: [] }, s.picture(5));
    const more = (await s.owner("GET", `/evenings/${s.evening}`)).json<typeof list>();
    expect(more.pictures.at(-1)).toMatchObject({ why: "person", whole: true });
    const path = `/pictures/${list.pictures[2]!.id}`;
    const res = await s.owner("GET", path);
    expect(res.rawPayload).toEqual(s.picture(3));
    expect(res.headers).toMatchObject({ "content-type": "image/jpeg", "cache-control": "no-store" });
    for (const auth of [undefined, `Bearer ${s.a.key}`, "Code wrong"])
      expect((await s.ask("GET", path, auth)).statusCode).toBe(401);
    for (const wrong of ["/pictures/nope", "/pictures/..%2f..%2fknurl.db", "/evenings/nope"])
      expect((await s.owner("GET", wrong)).statusCode, wrong).toBe(404);
  });

  it("puts everything about an evening in the download, and nothing about who played", async () => {
    const s = await evening();
    const link = await s.owner("POST", `/evenings/${s.evening}/download`);
    expect(link.statusCode).toBe(201);
    const { url } = link.json<{ url: string }>();
    expect(url).not.toContain(CODE);
    const res = await s.app.inject({ url });
    expect(res.headers).toMatchObject({ "content-type": "application/zip", "cache-control": "no-store" });
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="knurl-training-2026-12-23-${s.evening}.zip"`,
    );
    const files = unzip(res.rawPayload);
    const folder = `training/2026-12-23-${s.evening}`;
    expect([...files.keys()]).toEqual([
      "README.txt",
      `${folder}/0001-game1-turn00-A-dart.jpg`,
      `${folder}/0002-game1-turn00-B-dart.jpg`,
      `${folder}/0003-game1-turn01-B-person.jpg`,
      `${folder}/0004-game1-turn01-A-no-board.jpg`,
      `${folder}/pictures.jsonl`,
      `${folder}/visits.jsonl`,
    ]);
    expect(files.get(`${folder}/0003-game1-turn01-B-person.jpg`)).toEqual(s.picture(3));
    const lines = (name: string) =>
      files
        .get(`${folder}/${name}.jsonl`)!
        .toString()
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines("pictures")[1]).toMatchObject({
      ...{ file: "0002-game1-turn00-B-dart.jpg", phone: "B", game: 1, turn: 0, dart: 2, why: "dart", seconds: 61 },
      ...{ width: 1002, height: 1000, moved: false, model: "knurl-darts-0.1.0.onnx", app: "abc1234" },
    });
    expect(lines("pictures")[1]!.tips).toHaveLength(2);
    // Phone B saw an S1 where the score has an S5; in the second visit both agree.
    expect(lines("visits").map((v) => [v.game, v.turn, v.complete, v.check])).toEqual([
      [1, 0, false, true],
      [1, 1, true, false],
    ]);
    const all = [...files].map(([name, data]) => name + data.toString("latin1")).join("");
    for (const never of ["Annemarie", "Bob", "ROOM22", s.game, s.a.key, CODE]) expect(all).not.toContain(never);
  });

  it("asks to look at every picture of an empty board, where a missed dart can still be in it", async () => {
    const s = await evening();
    for (const turn of [0, 1])
      await s.send(s.b.key, { game: s.game, turn, why: "empty", tips: [] }, s.picture(6 + turn));
    const { url } = (await s.owner("POST", `/evenings/${s.evening}/download`)).json<{ url: string }>();
    const files = unzip((await s.app.inject({ url })).rawPayload);
    const lines = [...files]
      .find(([name]) => name.endsWith("/pictures.jsonl"))![1]
      .toString()
      .trim()
      .split("\n");
    const pictures = lines.map((l) => JSON.parse(l) as { why: string; turn: number; check: boolean });
    expect(pictures.map((p) => [p.why, p.turn, p.check])).toEqual([
      ["dart", 0, false],
      ["dart", 0, false],
      ["person", 1, false],
      ["no-board", 1, false],
      ["empty", 0, true],
      ["empty", 1, true],
    ]);
  });

  it("gives a link that works once and for a minute, for one evening or for everything", async () => {
    const s = await evening();
    await s.send(s.a.key, { room: "OTHER2", game: "g_other" });
    const get = async (url: string, method: "GET" | "HEAD" = "GET") => s.app.inject({ url, method });
    const ask = async (path: string) => (await s.owner("POST", path)).json<{ url: string }>().url;
    const all = await ask("/download");
    // A browser that only looks first doesn't use it up.
    expect((await get(all, "HEAD")).statusCode).toBe(404);
    const files = unzip((await get(all)).rawPayload);
    expect([...files.keys()].filter((f) => f.endsWith(".jpg"))).toHaveLength(5);
    expect((await get(all)).statusCode).toBe(404);
    const late = await ask("/download");
    s.clock.now += 60_001;
    expect((await get(late)).statusCode).toBe(404);
    expect((await get("/api/training/download/nope")).statusCode).toBe(404);
    expect((await s.ask("POST", "/download")).statusCode).toBe(401);
    expect((await s.owner("POST", "/evenings/nope/download")).statusCode).toBe(404);
  });

  it("says which evenings haven't been downloaded as they are now", async () => {
    const s = await evening();
    await s.owner("PATCH", `/evenings/${s.evening}`, { testOnly: true });
    const downloaded = async () => (await s.overview()).evenings.map((e) => e.downloaded);
    const url = async () => (await s.owner("POST", `/evenings/${s.evening}/download`)).json<{ url: string }>().url;
    expect(await downloaded()).toEqual(["no"]);
    // Only asked for.
    await url();
    expect(await downloaded()).toEqual(["no"]);
    const files = unzip((await s.app.inject({ url: await url() })).rawPayload);
    expect([...files.keys()][1]).toMatch(/^test-only\//);
    expect(await downloaded()).toEqual(["yes"]);
    await s.tap("S4");
    expect(await downloaded()).toEqual(["changed"]);
    await s.app.inject({ url: await url() });
    expect(await downloaded()).toEqual(["yes"]);
    await s.send(s.a.key, { game: s.game, turn: 1 });
    expect(await downloaded()).toEqual(["changed"]);
  });

  it("says how much room there is, and how much has to stay free", async () => {
    const s = await start({ diskSpace: () => Promise.resolve({ free: 632e9, total: 933e9 }) });
    expect((await s.overview()).disk).toEqual({ free: 632e9, total: 933e9, neededFree: 93.3e9 });
    const fuller = await start({ diskSpace: () => Promise.resolve({ free: 40e9, total: 933e9 }), minFreeBytes: 20e9 });
    expect(await fuller.overview()).toMatchObject({ storage: "ok", disk: { neededFree: 20e9 } });
  });
});
