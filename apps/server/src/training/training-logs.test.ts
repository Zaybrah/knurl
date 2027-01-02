import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { exportEntries } from "./export";
import { fakeJpeg } from "./fake-jpeg";
import { allFiles, CODE, HOUR, START, start, unzip } from "./test-server";
import { zip } from "./zip";

const frame = (t: number, more: object = {}) => ({ t, type: "frame", ms: 90, board: true, tips: [], ...more });
const text = (lines: object[]) => lines.map((l) => JSON.stringify(l) + "\n").join("");
const lines = (file: Buffer | undefined) =>
  file!
    .toString()
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

it("puts one log for each phone and game in the download, in the order in which it was written", async () => {
  const s = await start();
  const [a, b] = [await s.addPhone(), await s.addPhone()];
  await s.send(a.key);
  const parts = [START + 1000, START + 31_000, START + 61_000].map((t) => [frame(t), frame(t + 100)]);
  s.clock.now += 62_000;
  // The second one was offline for a moment, and comes last.
  for (const i of [0, 2, 1]) expect((await s.sendLog(a.key, parts[i]!)).statusCode).toBe(201);
  await s.sendLog(b.key, [frame(START + 62_000)]);
  await s.sendLog(b.key, [frame(START + 62_000, { ms: 91 })], { game: "g_second" });
  const [evening, ...rest] = (await s.overview()).evenings;
  expect(rest).toEqual([]);
  expect(evening).toMatchObject({
    ...{ pictures: 1, phones: [a.id, b.id], downloaded: "no" },
    logs: [
      { phone: a.id, bytes: text(parts.flat()).length },
      { phone: b.id, bytes: 2 * text([frame(START)]).length },
    ],
  });
  const files = await s.unzipped(evening!.id);
  const folder = `training/2026-12-23-${evening!.id}`;
  expect([...files.keys()]).toEqual([
    "README.txt",
    ...["0001-game1-turn00-A-dart.jpg", "log-game1-A.jsonl", "log-game1-B.jsonl", "log-game2-B.jsonl"].map(
      (f) => `${folder}/${f}`,
    ),
    ...["pictures.jsonl", "visits.jsonl", "logs.jsonl"].map((f) => `${folder}/${f}`),
  ]);
  expect(files.get(`${folder}/log-game1-A.jsonl`)!.toString()).toBe(text(parts.flat()));
  expect(lines(files.get(`${folder}/logs.jsonl`))).toMatchObject([
    { file: "log-game1-A.jsonl", phone: "A", game: 1, lines: 6, leftOut: 0 },
    { file: "log-game1-B.jsonl", phone: "B", game: 1, lines: 1 },
    { file: "log-game2-B.jsonl", phone: "B", game: 2, lines: 1 },
  ]);
  expect((await s.overview()).evenings[0]!.downloaded).toBe("yes");
  await s.sendLog(a.key, [frame(START + 90_000)]);
  expect((await s.overview()).evenings[0]!.downloaded).toBe("changed");
});

it("keeps only what a log has, and nothing about who played", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  const sent = [
    frame(START, { player: "Annemarie", room: "ROOM22" }),
    { t: START, type: "note", text: "Annemarie" },
    { t: START, type: "state", seq: 1, game: 1, name: "Annemarie", id: "g_first", turn: 0, player: 0, darts: [] },
  ];
  expect((await s.sendLog(key, sent)).statusCode).toBe(201);
  const files = await s.unzipped();
  const all = [...files].map(([name, data]) => name + data.toString("latin1")).join("");
  for (const never of ["Annemarie", "ROOM22", "g_first", key, CODE]) expect(all).not.toContain(never);
  const [name] = [...files.keys()].filter((f) => f.endsWith("logs.jsonl"));
  expect(lines(files.get(name!))).toMatchObject([{ lines: 2, leftOut: 1 }]);
});

it("says how a phone's clock lies beside the pictures, however wrong it is and however late a part comes", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.send(key);
  const wrong = -3 * HOUR;
  const made = START + 40_000;
  // One that took two seconds to get here, and one that took none.
  s.clock.now = made + 2000;
  await s.sendLog(key, [frame(made + wrong)], { at: made + wrong });
  s.clock.now = made + 30_000;
  await s.sendLog(key, [frame(made + 30_000 + wrong)], { at: made + 30_000 + wrong });
  // And one from when it was offline for an hour.
  s.clock.now += HOUR;
  await s.sendLog(key, [frame(made + 60_000 + wrong)], { at: made + 60_000 + wrong, age: HOUR - 30_000 });
  // Another phone, of which everything comes late.
  const late = await s.addPhone();
  await s.sendLog(late.key, [frame(made)], { at: made, age: HOUR + 30_000 });
  const files = [...(await s.unzipped())];
  const file = (end: string) => lines(files.find(([name]) => name.endsWith(end))![1]);
  const [{ start: at }, { start: other }] = file("/logs.jsonl") as [{ start: number }, { start: number }];
  expect(other).toBe(START);
  expect(file("-A.jsonl").map((l) => ((l.t as number) - at) / 1000)).toEqual([40, 70, 100]);
});

it("makes an evening of a log without pictures, which the first picture joins, with the score", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.sendLog(key, [frame(START)], { game: "g_second" });
  expect((await s.overview()).evenings).toMatchObject([{ pictures: 0, bytes: 0, from: START, going: true }]);
  expect((await s.overview()).phones).toMatchObject([{ pictures: 0, lastLog: START }]);
  const names = async () => [...(await s.unzipped()).keys()].map((f) => f.replace(/^.*\//, ""));
  expect(await names()).toEqual(["README.txt", "log-game1-A.jsonl", "pictures.jsonl", "visits.jsonl", "logs.jsonl"]);
  s.clock.now += 5 * HOUR;
  await s.sendLog(key, [frame(s.clock.now)], { game: "g_second" });
  s.clock.now += 5 * HOUR;
  // 10 hours after the first part, but 5 after the last one.
  await s.send(key, { game: "g_second" });
  expect((await s.overview()).evenings).toMatchObject([{ pictures: 1, from: START }]);
  expect(await names()).toContain("0001-game1-turn00-A-dart.jpg");
  s.clock.now += 7 * HOUR;
  await s.sendLog(key, [frame(s.clock.now)]);
  expect((await s.overview()).evenings).toHaveLength(2);
});

it("takes only a log, from a phone with a key, of a game in that room", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  const code = async (more: object, log: object[] = [frame(START)]) => (await s.sendLog(key, log, more)).statusCode;
  expect((await s.sendLog("nope", [frame(START)])).statusCode).toBe(401);
  expect((await s.sendLog(CODE, [frame(START)])).statusCode).toBe(401);
  expect(await code({ player: "Ann" })).toBe(400);
  expect(await code({}, [{ t: 1, type: "note" }])).toBe(400);
  expect(await code({}, [])).toBe(400);
  expect(
    await code(
      {},
      Array.from({ length: 5001 }, () => 1 as unknown as object),
    ),
  ).toBe(400);
  expect(await code({ game: "g_other" })).toBe(410);
  expect(await code({ room: "NOROOM" })).toBe(410);
  expect(await code({ age: 49 * HOUR })).toBe(410);
  const many = Array.from({ length: 4000 }, (_, i) => frame(START + i));
  expect(await code({}, many)).toBe(413);
  expect(s.files()).toEqual([]);
  expect((await s.overview()).evenings).toEqual([]);
});

it("allows a phone 30 parts a minute and 3,000 a day, apart from its pictures", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  let nth = 0;
  const send = async () => (await s.sendLog(key, [frame(START + nth++)])).statusCode;
  for (let i = 0; i < 30; i++) expect(await send()).toBe(201);
  expect(await send()).toBe(429);
  expect((await s.send(key)).statusCode).toBe(201);
  for (let i = 30; i < 3000; i++) {
    if (i % 30 === 0) s.clock.now += 60_000;
    if ((await send()) !== 201) throw new Error(`refused part ${i}`);
  }
  s.clock.now += 60_000;
  expect(await send()).toBe(429);
  expect((await s.send(key)).statusCode).toBe(201);
}, 60_000);

it("deletes the logs with the pictures, and takes nothing back from before that", async () => {
  const s = await start();
  const [a, b] = [await s.addPhone(), await s.addPhone()];
  const fill = async (nth: number) => {
    for (const { key } of [a, b]) {
      await s.send(key);
      expect((await s.sendLog(key, [frame(s.clock.now + nth, { ms: key === a.key ? 1 : 2 })])).statusCode).toBe(201);
    }
  };
  const left = async () => {
    const o = await s.overview();
    const logs = o.evenings.flatMap((e) => e.logs.map((l) => l.phone));
    expect(s.files().filter((f) => f.endsWith(".log.gz"))).toHaveLength(logs.length);
    return logs;
  };
  await fill(1);
  const { id } = (await s.overview()).evenings[0]!;
  // One picture is only that one.
  const { pictures } = (await s.owner("GET", `/evenings/${id}`)).json<{ pictures: { id: string }[] }>();
  await s.owner("DELETE", `/pictures/${pictures[0]!.id}`);
  expect(await left()).toEqual([a.id, b.id]);
  await s.owner("DELETE", `/evenings/${id}?phone=${a.id}`);
  expect(await left()).toEqual([b.id]);
  // The phone never heard that it had arrived.
  expect((await s.sendLog(a.key, [frame(START + 1, { ms: 1 })])).statusCode).toBe(410);
  // Of the same evening, but made before the delete.
  expect((await s.sendLog(a.key, [frame(START + 5)], { age: 60_000 })).statusCode).toBe(410);
  s.clock.now += 7 * HOUR;
  await fill(2);
  const { deletes } = (await s.ask("GET", "/phone", `Bearer ${b.key}`)).json<{ deletes: number }>();
  await s.ask("DELETE", "/phone/pictures", `Bearer ${b.key}`);
  expect(await left()).toEqual([a.id]);
  expect((await s.sendLog(b.key, [frame(START + 9)], { deletes })).statusCode).toBe(410);
  await s.owner("DELETE", "/pictures");
  expect(await left()).toEqual([]);
  expect(s.files()).toEqual([]);
  expect((await s.overview()).evenings).toEqual([]);
});

it("also remembers that an evening with only logs was deleted", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.sendLog(key, [frame(START)]);
  s.clock.now += 60_000;
  await s.owner("DELETE", `/evenings/${(await s.overview()).evenings[0]!.id}`);
  expect((await s.sendLog(key, [frame(START + 1)], { age: 30_000 })).statusCode).toBe(410);
  s.clock.now += 60_000;
  expect((await s.sendLog(key, [frame(START + 120_000)])).statusCode).toBe(201);
});

it("takes no line from before an evening was deleted, also in a part that was made after that", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.sendLog(key, [frame(START)]);
  s.clock.now += 60_000;
  await s.owner("DELETE", `/evenings/${(await s.overview()).evenings[0]!.id}`);
  const deleted = s.clock.now;
  s.clock.now += 40_000;
  const part = async (from: number, wrong = 0) =>
    (await s.sendLog(key, [frame(s.clock.now + wrong), frame(from + wrong)], { at: s.clock.now + wrong })).statusCode;
  expect(await part(deleted - 1000)).toBe(410);
  // Also when that phone's clock is an hour behind.
  expect(await part(deleted - 1000, -HOUR)).toBe(410);
  expect((await s.overview()).evenings).toEqual([]);
  expect(await part(deleted + 15_000, -HOUR)).toBe(201);
});

it("takes at most 50 MB of one phone in one game", async () => {
  const s = await start();
  const [a, b] = [await s.addPhone(), await s.addPhone()];
  // The same lines again and again: large in the download, and small on the disk.
  const many = Array.from({ length: 2300 }, (_, i) => frame(START + 10_000 + i));
  let nth = 0;
  const send = async (key: string, game = "g_first") => {
    if (nth % 30 === 0) s.clock.now += 60_000;
    return (await s.sendLog(key, [frame(START + nth++), ...many], { game })).statusCode;
  };
  const each = text([frame(START), ...many]).length;
  const most = Math.ceil(50_000_000 / each);
  for (let i = 0; i < most; i++) expect(await send(a.key)).toBe(201);
  expect(await send(a.key)).toBe(413);
  expect(await send(b.key)).toBe(201);
  for (let i = 0; i < 2; i++) expect(await send(a.key, "g_second")).toBe(201);
}, 60_000);

describe("a log in a download", () => {
  const parts: Record<string, string> = { "1": "first\n", "2": "second\n" };
  const log = { phone: 1, game: 1, parts: ["1", "2", "gone"], lines: 2, leftOut: 0, start: 0 };
  const evening = {
    id: "e",
    from: START,
    to: START,
    testOnly: false,
    testPhones: [],
    phones: [1],
    pictures: [],
    visits: [],
    logs: [log],
  };
  const read = (id: string) => Promise.resolve(parts[id] === undefined ? null : Buffer.from(parts[id]));
  const file = (readLog: typeof read) => zip(exportEntries([evening], read, readLog));

  it("is never in memory as a whole", async () => {
    const order: string[] = [];
    const out: Buffer[] = [];
    for await (const chunk of file((id) => (order.push(`read ${id}`), read(id)))) {
      if (Object.values(parts).includes(chunk.toString())) order.push("sent");
      out.push(chunk);
    }
    const first = ["read 1", "read 2", "read gone"];
    expect(order).toEqual([...first, "read 1", "sent", "read 2", "sent"]);
    const files = unzip(Buffer.concat(out));
    expect([...files].find(([name]) => name.endsWith("log-game1-A.jsonl"))![1].toString()).toBe("first\nsecond\n");
  });

  it("breaks the download off when a part is deleted during it, instead of giving a wrong file", async () => {
    let reads = 0;
    const all = async () => {
      for await (const _ of file((id) => (++reads > 3 ? Promise.resolve(null) : read(id))));
    };
    await expect(all()).rejects.toThrow("changed during the download");
  });
});

it("keeps the logs when a server from before them has run in between", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.send(key);
  await s.sendLog(key, [frame(START)]);
  await s.stop();
  // What that one looks through, and deletes when it doesn't know it.
  const names = readdirSync(join(s.base, "training", "pictures"));
  expect(names).toEqual([expect.stringMatching(/^[0-9a-f]+\.jpg$/)]);
});

it("stores a part once when the phone sends it again", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  for (let i = 0; i < 2; i++) expect((await s.sendLog(key, [frame(START)])).statusCode).toBe(201);
  expect(s.files()).toHaveLength(1);
});

it("remembers a phone that was removed for as long as it has a log here", async () => {
  const s = await start();
  const { id, key } = await s.addPhone();
  await s.sendLog(key, [frame(START)]);
  expect((await s.owner("DELETE", `/phones/${id}`)).statusCode).toBe(204);
  expect((await s.overview()).phones).toMatchObject([{ id, on: false }]);
  expect((await s.sendLog(key, [frame(START + 1)])).statusCode).toBe(401);
  await s.owner("DELETE", `/phones/${id}/pictures`);
  expect((await s.overview()).phones).toEqual([]);
});

it("counts the logs for the room there is, and takes none without it", async () => {
  const s = await start({ maxBytes: 1_000_000 });
  const { key } = await s.addPhone();
  const { used } = await s.overview();
  await s.sendLog(key, [frame(START)]);
  expect((await s.overview()).used).toBeGreaterThan(used);
  const picture = (i: number, bytes: number) => fakeJpeg(1080, 1080, { scans: [[i, ...Array<number>(bytes).fill(7)]] });
  let i = 0;
  for (const bytes of [200_000, 40_000]) while ((await s.send(key, {}, picture(i, bytes))).statusCode === 201) i++;
  const codes = [];
  for (let i = 1; i < 30; i++) codes.push((await s.sendLog(key, [frame(START + i)])).statusCode);
  expect(codes).toContain(507);
  expect((await s.overview()).used).toBeLessThanOrEqual(1_000_000);
});

it("cleans up after a crash", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  for (let i = 0; i < 3; i++) await s.sendLog(key, [frame(START + i)]);
  await s.stop();
  const dir = join(s.base, "training", "logs");
  const [gone, cut, fine] = readdirSync(dir).sort();
  rmSync(join(dir, gone!));
  writeFileSync(join(dir, cut!), "half");
  writeFileSync(join(dir, "ffff.log.gz"), "without a row");
  const again = await start({ dir: s.base });
  expect(again.files()).toEqual([fine]);
  expect((await again.overview()).evenings).toMatchObject([{ logs: [{ bytes: text([frame(START)]).length }] }]);
});

it("forgets the room and the game two days after the last part", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.send(key);
  s.clock.now += 5 * HOUR;
  await s.sendLog(key, [frame(START)]);
  await s.stop();
  const known = ["ROOM22", "g_first"];
  // The picture is older than that, and the log isn't.
  const before = await start({ dir: s.base, now: START + 52 * HOUR });
  for (const id of known) expect(allFiles(s.base)).toContain(id);
  await before.stop();
  await start({ dir: s.base, now: START + 54 * HOUR });
  for (const id of known) expect(allFiles(s.base)).not.toContain(id);
});

it("goes on with the pictures of a server from before the logs, and knows who was in its downloads", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  const other = await s.addPhone();
  await s.send(key);
  await s.unzipped();
  await s.send(other.key, { room: "OTHER2", game: "g_other" });
  await s.stop();
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  db.exec(
    "DROP TRIGGER let_in; DROP TRIGGER told_picture; DROP TRIGGER told_log; DROP TABLE told; ALTER TABLE phones DROP COLUMN yes_text; ALTER TABLE phones DROP COLUMN yes_ai; DROP TABLE board_marks; DROP TABLE board_pictures; DROP TABLE board_sessions; DROP TABLE darts_links; DROP TRIGGER new_picture; DROP TRIGGER new_test_log; DROP TRIGGER tests_not_ticked; DROP TRIGGER tests_strict; DROP TRIGGER trained; ALTER TABLE phones DROP COLUMN tests; ALTER TABLE phones DROP COLUMN trained_at; DROP TABLE visited; DROP TABLE visitor_evenings; DROP TABLE visitor_parts; ALTER TABLE phones DROP COLUMN visitor; ALTER TABLE phones DROP COLUMN barred; DROP TABLE copied; DROP TABLE lost; DROP INDEX phones_off_key; ALTER TABLE phones DROP COLUMN off_key; ALTER TABLE phones DROP COLUMN downloaded; DROP TABLE links; ALTER TABLE phones DROP COLUMN link; ALTER TABLE phones DROP COLUMN allows; ALTER TABLE phones DROP COLUMN strict; DROP TABLE taken_back; DROP TABLE gone; ALTER TABLE evenings DROP COLUMN removed; DROP VIEW kept; DROP TABLE logs; PRAGMA user_version = 4;",
  );
  db.close();
  const after = await start({ dir: s.base });
  expect((await after.sendLog(key, [frame(START)])).statusCode).toBe(201);
  const { evenings } = await after.overview();
  expect(evenings.map((e) => [e.pictures, e.logs.map((l) => l.phone)]).sort()).toEqual([
    [1, []],
    [1, [1]],
  ]);
  const left = async (k: string) => (await after.ask("GET", "/phone/left", `Bearer ${k}`)).json<object>();
  expect(await left(key)).toEqual({ on: true, server: true, copies: true });
  expect(await left(other.key)).toEqual({ on: true, server: true, copies: false });
  const deleted = await after.ask("DELETE", "/phone/pictures", `Bearer ${key}`);
  expect(deleted.json()).toMatchObject({ downloaded: true });
});

it("says on what kind of phone the games of an evening were, as their logs say", async () => {
  const s = await start();
  const [a, b, c] = [await s.addPhone(), await s.addPhone(), await s.addPhone()];
  const kind = { browser: "Safari", model: "iPhone", camera: { kind: "main" } };
  // The first one only knows it in its second part, and the last one never says it.
  await s.sendLog(a.key, [frame(START)]);
  await s.sendLog(c.key, [frame(START + 1)]);
  const kinds = async () => ((await s.overview()).evenings[0] as { kinds?: object }).kinds;
  expect(await kinds()).toBeUndefined();
  await s.sendLog(a.key, [{ t: START + 5000, type: "device", ...kind }, frame(START + 5000)]);
  await s.sendLog(b.key, [{ t: START, type: "device", system: "Android" }, frame(START + 2)], { game: "g_second" });
  const both = [
    { phone: a.id, kind },
    { phone: b.id, kind: { system: "Android" } },
  ];
  expect(await kinds()).toEqual(both);
  // It's read once: a part never changes.
  for (const file of readdirSync(join(s.base, "training", "logs")))
    writeFileSync(join(s.base, "training", "logs", file), "");
  expect(await kinds()).toEqual(both);
  // And it goes with the logs.
  await s.ask("DELETE", "/phone/pictures", `Bearer ${a.key}`);
  expect(await kinds()).toEqual(both.slice(1));
});
