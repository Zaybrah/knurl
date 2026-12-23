import { packPicture, TRAINING_CONTENT_TYPE, type TrainingPicture } from "@knurl/protocol/training";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app";
import { Store } from "../store";
import { fakeJpeg, segment } from "./fake-jpeg";
import type { DiskSpace } from "./training-store";

const CODE = "a-Long-Random-Code-4711";
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 23, 19, 0, 0);

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

interface Options {
  code?: string;
  maxBytes?: number;
  diskSpace?: () => Promise<DiskSpace>;
  dir?: string;
  now?: number;
}

/** A server that takes training pictures, with a room in which two games were played. */
async function start({ code = CODE, maxBytes = 50e6, diskSpace, dir, now = START }: Options = {}) {
  const base = dir ?? mkdtempSync(join(tmpdir(), "knurl-training-"));
  if (!dir) cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  const clock = { now };
  const store = new Store(join(base, "knurl.db"), () => clock.now);
  const app = await buildApp({
    store,
    now: () => clock.now,
    training: {
      dir: join(base, "training"),
      code: code || undefined,
      maxBytes,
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
  const addPhone = async () => (await owner("POST", "/phones")).json<{ id: number; key: string }>();
  const point = { x: 540, y: 200, confidence: 0.9 };
  /** With `half`, the second half of it is only sent after that. */
  const send = async (
    key: string,
    info: Partial<TrainingPicture> = {},
    jpeg: Uint8Array = fakeJpeg(1080, 1080),
    half?: () => Promise<unknown>,
  ) => {
    const all: TrainingPicture = {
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
    evenings: { id: string; pictures: number; phones: number[]; testOnly: boolean; going: boolean; from: number }[];
    phones: { id: number; pictures: number; on: boolean }[];
  }
  const files = () => readdirSync(join(base, "training", "pictures")).sort();
  return {
    ...{ app, base, clock, ask, owner, addPhone, send, stop, files },
    overview: async () => (await owner("GET", "/")).json<Overview>(),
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
    expect((await s.ask("GET", "/phone", `Bearer ${a.key}`)).json()).toEqual({ id: a.id, pictures: 1, storage: "ok" });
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
    expect((await s.ask("DELETE", "/phone/pictures", `Bearer ${a.key}`)).json()).toEqual({ deleted: 1 });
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
  const picture = (bytes: number) => fakeJpeg(1080, 1080, { scans: [Array<number>(bytes).fill(7)] });
  const onDisk = (base: string) => {
    const dir = join(base, "training", "pictures");
    return readdirSync(dir).reduce((sum, f) => sum + readFileSync(join(dir, f)).length, 0);
  };

  it("never goes over the maximum, also with many pictures at once, and takes more after a delete", async () => {
    const maxBytes = 2_000_000;
    const s = await start({ maxBytes });
    const phones = await Promise.all(Array.from({ length: 4 }, () => s.addPhone()));
    const codes = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => (await s.send(phones[i % 4]!.key, {}, picture(150_000))).statusCode),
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
    expect((await s.send(phones[1]!.key, {}, picture(150_000))).statusCode).toBe(201);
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
    // The phones can go on.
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
    const { key } = await s.addPhone();
    hold = true;
    const sending = s.send(key);
    await expect.poll(() => release.toString()).not.toBe("() => {}");
    hold = false;
    expect((await s.ask("DELETE", "/phone/pictures", `Bearer ${key}`)).json()).toEqual({ deleted: 0 });
    release();
    expect((await sending).statusCode).toBe(410);
    expect(s.files()).toEqual([]);
    expect((await s.overview()).evenings).toEqual([]);
  });

  it("also deletes a picture that is halfway in, but not another phone's", async () => {
    const s = await start();
    const [a, b] = [await s.addPhone(), await s.addPhone()];
    const sent = async (meanwhile: () => Promise<{ statusCode: number }>) => {
      let deleted = 0;
      const res = await s.send(a.key, {}, fakeJpeg(1080, 1080), async () => {
        deleted = (await meanwhile()).statusCode;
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
