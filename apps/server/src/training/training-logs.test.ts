import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { fakeJpeg } from "./fake-jpeg";
import { allFiles, CODE, HOUR, START, start } from "./test-server";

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
      expect((await s.sendLog(key, [frame(START + nth, { ms: key === a.key ? 1 : 2 })])).statusCode).toBe(201);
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
  const large = (i: number) => fakeJpeg(1080, 1080, { scans: [[i, ...Array<number>(290_000).fill(7)]] });
  for (let i = 0; i < 3; i++) await s.send(key, {}, large(i));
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
  const dir = join(s.base, "training", "pictures");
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

it("goes on with the pictures of a server from before the logs", async () => {
  const s = await start();
  const { key } = await s.addPhone();
  await s.send(key);
  await s.stop();
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  db.exec("DROP VIEW kept; DROP TABLE logs; PRAGMA user_version = 4;");
  db.close();
  const after = await start({ dir: s.base });
  expect((await after.sendLog(key, [frame(START)])).statusCode).toBe(201);
  expect((await after.overview()).evenings).toMatchObject([{ pictures: 1, logs: [{ phone: 1 }] }]);
});
