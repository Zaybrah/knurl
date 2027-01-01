import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { beforeAll, expect, it, vi } from "vitest";
import { fetchEvenings, unzip } from "./fetch-evenings";
import { cleanup, CODE, HOUR, START, start } from "./test-server";

const frame = (t: number, ms = 90) => ({ t, type: "frame", ms, board: true, tips: [] });

/** A server on a real port, an evening on it that is over, and an empty folder to fetch to. */
async function ready(options: Parameters<typeof start>[0] = {}) {
  const s = await start(options);
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const [a, b] = [await s.addPhone(), await s.addPhone()];
  for (const game of ["g_first", "g_second"]) await s.send(a.key, { game });
  await s.sendLog(a.key, [frame(START)]);
  await s.send(b.key);
  s.clock.now += 7 * HOUR;
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const fetchAll = async (more: object = {}) => {
    const said: string[] = [];
    await fetchEvenings({ server, code: CODE, to, say: (line) => said.push(line), ...more });
    return said;
  };
  const folders = () =>
    ["training", "test-only", "visitors"].flatMap((kind) => readdirSync(join(to, kind)).map((f) => `${kind}/${f}`));
  return { ...s, a, b, server, to, fetchAll, folders, id: (await s.overview()).evenings[0]!.id };
}
const urlOf = (asked: Parameters<typeof fetch>[0]) => (asked instanceof Request ? asked.url : asked.toString());
/** The clock on this computer, because the time zone can be any. */
const at = (t: number) => new Date(t).toTimeString().slice(0, 5);

/**
 * The first server and the first download take ten times as long as the next ones when all tests of the repository start at
 * once. That isn't what the first test is about.
 */
beforeAll(async () => {
  await (await ready()).fetchAll();
  for (const f of cleanup.splice(0).reverse()) await f();
});

it("fetches an evening and says what is in it", async () => {
  const s = await ready();
  const said = await s.fetchAll();
  expect(said[0]).toMatch(
    new RegExp(
      `^2026-12-2[34] ${at(START)}-${at(START)} · 2 games · phone A: 2 pictures, 1 log \\(0\\.0 MB\\), for training, for an AI service only if the owner says so · phone B: 1 picture, no log, for training, for an AI service only if the owner says so$`,
    ),
  );
  const folder = `training/2026-12-23-${s.id}`;
  expect(s.folders()).toEqual([folder]);
  const files = readdirSync(join(s.to, folder)).sort();
  expect(files).toEqual([
    ...["0001-game1-turn00-A-dart.jpg", "0002-game2-turn00-A-dart.jpg", "0003-game1-turn00-B-dart.jpg"],
    ...["log-game1-A.jsonl", "logs.jsonl", "pictures.jsonl", "visits.jsonl"],
  ]);
  const online = await s.unzipped(s.id);
  for (const f of files) expect(readFileSync(join(s.to, folder, f)), f).toEqual(online.get(`${folder}/${f}`));
  expect(readFileSync(join(s.to, "summary.txt"), "utf8")).toBe(`${said[0]}\n`);
  expect((await s.overview()).evenings[0]!.downloaded).toBe("yes");
  // Nothing about who played, or where, in what it says and keeps itself.
  const own = ["summary.txt", "fetched.json"].map((f) => readFileSync(join(s.to, f), "utf8")).join("");
  for (const never of ["Annemarie", "ROOM22", CODE, s.a.key]) expect(own).not.toContain(never);
});

it("fetches an evening once, and again when something changed", async () => {
  const s = await ready();
  await s.fetchAll();
  expect(await s.fetchAll()).toEqual(["Nothing new."]);
  await s.sendLog(s.b.key, [frame(START, 91)], { age: 7 * HOUR });
  expect((await s.fetchAll())[0]).toContain("phone B: 1 picture, 1 log");
  // Now only for testing: it isn't in the other folder any more.
  await s.owner("PATCH", `/evenings/${s.id}`, { testOnly: true });
  expect((await s.fetchAll())[0]).toMatch(/for testing, .*for testing, [^,]*$/);
  expect(s.folders()).toEqual([`test-only/2026-12-23-${s.id}`]);
  expect(readdirSync(s.to).filter((f) => f.includes("part"))).toEqual([]);
});

it("fetches an evening once more when it's from before its lines said what an AI service may see", async () => {
  const s = await ready();
  await s.fetchAll();
  const [state, list] = [join(s.to, "fetched.json"), join(s.to, `training/2026-12-23-${s.id}/pictures.jsonl`)];
  const said = () =>
    readFileSync(list, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { ai?: string }).ai);
  const asBefore = () => {
    for (const file of [state, list])
      writeFileSync(file, readFileSync(file, "utf8").replace(/,\s*"ai": ?(true|"ask")/g, ""));
  };
  asBefore();
  expect(said()).toEqual([undefined, undefined, undefined]);
  expect((await s.fetchAll())[0]).toContain("2 games");
  expect(said()).toEqual(["ask", "ask", "ask"]);
  expect(await s.fetchAll()).toEqual(["Nothing new."]);
  // One that isn't on the server any more can't be fetched again.
  asBefore();
  await s.owner("DELETE", `/evenings/${s.id}`);
  await s.fetchAll();
  expect(readFileSync(join(s.to, "summary.txt"), "utf8")).toContain("not for an AI service: from before that was kept");
});

it("stops at a server from before the marks, and leaves what is here where it is", async () => {
  const s = await ready();
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  await s.fetchAll();
  const before = s.folders();
  const list = (await s.owner("GET", "/")).json<{ evenings: Record<string, unknown>[] }>();
  const { address } = await other(() => ({
    body: { ...list, evenings: list.evenings.map(({ testPhones: _, ...e }) => ({ ...e, version: 99 })) },
  }));
  await expect(s.fetchAll({ server: address })).rejects.toThrow("version is too old");
  const { address: without } = await other(() => ({ body: { ...list, phones: undefined } }));
  await expect(s.fetchAll({ server: without })).rejects.toThrow("version is too old");
  expect(s.folders()).toEqual(before);
});

it("follows a no in a copy that the server can't replace, and says that it doesn't follow a yes", async () => {
  const s = await ready();
  await s.fetchAll();
  const [file] = readdirSync(join(s.base, "training", "pictures"));
  rmSync(join(s.base, "training", "pictures", file!));
  const strict = (testOnly: boolean) => s.owner("PATCH", `/phones/${s.b.id}`, { testOnly });
  await strict(true);
  const said = await s.fetchAll();
  expect(said[0]).toMatch(/^Phone B is only for testing now, and so is the copy here/);
  expect(said[1]).toMatch(
    /has lost something.*phone A: [^·]*, for training, [^·]* · phone B: [^·]*, only for testing, [^·]* · /,
  );
  expect(said).toHaveLength(3);
  expect(await s.fetchAll()).toEqual([said[1], "Nothing new."]);
  await strict(false);
  expect((await s.fetchAll())[1]).toContain("stays in the folder for testing");
  // The whole evening.
  await s.owner("PATCH", `/evenings/${s.id}`, { testOnly: true });
  expect((await s.fetchAll())[0]).toMatch(/^Phone A is only for testing now/);
  expect(s.folders()).toEqual([`test-only/2026-12-23-${s.id}`]);
});

/** An evening that was fetched, with someone in it who allows training, and that the owner then deleted to make room. */
async function madeRoom() {
  const s = await ready();
  const friend = await s.addPhoneByLink(true);
  await s.send(friend.key, { age: 7 * HOUR });
  await s.sendLog(friend.key, [frame(START, 95)], { age: 7 * HOUR });
  await s.fetchAll();
  await s.owner("DELETE", `/evenings/${s.id}`);
  const names = (kind: string) => {
    const dir = join(s.to, kind, `2026-12-23-${s.id}`);
    return existsSync(dir) ? readdirSync(dir).filter((f) => /jpg$|^log-/.test(f)) : [];
  };
  const lines = (kind: string, file: string) =>
    readFileSync(join(s.to, kind, `2026-12-23-${s.id}`, file), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { phone: string }).phone)
      .join("");
  const mine = (all: string[]) => all.filter((f) => /-C[-.]/.test(f)).length;
  return { ...s, friend, names, lines, mine };
}

it.each([
  ["at once", false],
  ["after a run in between", true],
])("deletes someone's part of a copy when the owner had made room first, %s", async (_, between) => {
  const s = await madeRoom();
  if (between) await s.fetchAll();
  expect(s.mine(s.names("training"))).toBe(2);
  // Also when the owner removed that phone, and long after.
  await s.owner("DELETE", `/phones/${s.friend.id}`);
  s.clock.now += 400 * 24 * HOUR;
  await s.stop();
  const other = await start({ dir: s.base, now: s.clock.now });
  await other.app.listen({ port: 0, host: "127.0.0.1" });
  const server = `http://127.0.0.1:${(other.app.server.address() as AddressInfo).port}`;
  const res = await other.ask("DELETE", "/phone/pictures", `Bearer ${s.friend.key}`);
  expect(res.json()).toMatchObject({ deleted: 0, downloaded: true });
  const said = await s.fetchAll({ server });
  expect(said[0]).toMatch(/^Phone C was deleted on the server, and now here too/);
  expect(said[1]).not.toContain("phone C");
  expect(s.names("training")).toHaveLength(4);
  expect(s.mine(s.names("training"))).toBe(0);
  expect(s.lines("training", "pictures.jsonl") + s.lines("training", "logs.jsonl")).toBe("AABA");
  expect(await s.fetchAll({ server })).toEqual([said[1], "Nothing new."]);
});

it("moves someone's part of a copy when he says no after the owner had made room", async () => {
  const s = await madeRoom();
  await s.ask("PATCH", "/phone", `Bearer ${s.friend.key}`, { allows: false });
  const said = await s.fetchAll();
  expect(said[0]).toMatch(/^Phone C is only for testing now, and so is the copy here/);
  expect(said[1]).toMatch(
    /phone C: 1 picture, 1 log [^·]*, only for testing, [^·]* · training and testing with the same/,
  );
  expect(s.mine(s.names("training"))).toBe(0);
  expect(s.names("training")).toHaveLength(4);
  expect(s.names("test-only")).toHaveLength(2);
  expect(s.mine(s.names("test-only"))).toBe(2);
  const all = (kind: string) => ["pictures.jsonl", "logs.jsonl", "split.jsonl"].map((f) => s.lines(kind, f)).join(" ");
  expect([all("training"), all("test-only")]).toEqual(["AAB A ABC", "C C ABC"]);
  const visits = (kind: string) => readFileSync(join(s.to, kind, `2026-12-23-${s.id}`, "visits.jsonl"), "utf8");
  expect(visits("test-only")).toBe(visits("training"));
  expect(await s.fetchAll()).toEqual([said[1], "Nothing new."]);
  // A yes doesn't bring it back, and a delete still finds it.
  await s.ask("PATCH", "/phone", `Bearer ${s.friend.key}`, { allows: true });
  expect(await s.fetchAll()).toEqual([said[1], "Nothing new."]);
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.friend.key}`);
  await s.fetchAll();
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`]);
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`))).not.toContain("split.jsonl");
  // Everyone: then the folder for training is gone.
  for (const { id } of [s.a, s.b]) await s.owner("PATCH", `/phones/${id}`, { testOnly: true });
  expect((await s.fetchAll())[0]).toMatch(/^Phone A and B is only/);
  expect(s.folders()).toEqual([`test-only/2026-12-23-${s.id}`]);
});

it("finishes a move that was stopped halfway", async () => {
  const s = await madeRoom();
  await s.ask("PATCH", "/phone", `Bearer ${s.friend.key}`, { allows: false });
  const file = s.names("training").find((f) => /-C-/.test(f))!;
  const evening = `2026-12-23-${s.id}`;
  mkdirSync(join(s.to, "test-only", evening), { recursive: true });
  renameSync(join(s.to, "training", evening, file), join(s.to, "test-only", evening, file));
  expect((await s.fetchAll())[1]).toMatch(/phone C: 1 picture, 1 log [^·]*, only for testing/);
  expect(s.lines("test-only", "pictures.jsonl")).toBe("C");
});

it("deletes someone's part of a copy of an evening that the server lost, and nothing else of it", async () => {
  const s = await ready();
  await s.fetchAll();
  await s.stop();
  for (const f of ["pictures", "logs"]) rmSync(join(s.base, "training", f), { recursive: true });
  const other = await start({ dir: s.base, now: s.clock.now });
  await other.app.listen({ port: 0, host: "127.0.0.1" });
  const server = `http://127.0.0.1:${(other.app.server.address() as AddressInfo).port}`;
  expect(await s.fetchAll({ server, deleteCopies: true })).toEqual([
    expect.stringContaining("nobody deleted it there"),
    "Nothing new.",
  ]);
  const res = await other.ask("DELETE", "/phone/pictures", `Bearer ${s.b.key}`);
  expect(res.json()).toMatchObject({ downloaded: true });
  // It cleans up at each start.
  await other.stop();
  const later = await start({ dir: s.base, now: s.clock.now });
  await later.app.listen({ port: 0, host: "127.0.0.1" });
  const address = `http://127.0.0.1:${(later.app.server.address() as AddressInfo).port}`;
  const said = await s.fetchAll({ server: address, deleteCopies: true });
  expect(said[0]).toMatch(/^Phone B was deleted/);
  expect(said[1]).toMatch(/nobody deleted it there.*phone A: 2 pictures, 1 log [^·]*$/);
  expect(here(s)).toEqual(["AAA", "AAA"]);
});

it("keeps what the server lost of one phone when another one deletes the rest", async () => {
  const s = await ready();
  await s.fetchAll();
  const files = () =>
    ["pictures", "logs"].flatMap((f) => readdirSync(join(s.base, "training", f)).map((n) => join(f, n)));
  const all = files();
  await s.owner("DELETE", "/phones/99/pictures");
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  const ofB = (db.prepare("SELECT id FROM pictures WHERE phone = ?").all(s.b.id) as { id: string }[]).map((p) => p.id);
  db.close();
  await s.stop();
  for (const f of all) if (!ofB.some((id) => f.includes(id))) rmSync(join(s.base, "training", f));
  const other = await start({ dir: s.base, now: s.clock.now });
  await other.app.listen({ port: 0, host: "127.0.0.1" });
  const server = `http://127.0.0.1:${(other.app.server.address() as AddressInfo).port}`;
  await other.ask("DELETE", "/phone/pictures", `Bearer ${s.b.key}`);
  expect((await s.fetchAll({ server }))[0]).toMatch(/^Phone B was deleted/);
  expect(here(s)).toEqual(["AAA", "AAA"]);
});

it("takes the split away with the only phone for testing", async () => {
  const s = await ready();
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  await s.fetchAll();
  expect(s.folders()).toHaveLength(2);
  await s.owner("DELETE", `/phones/${s.b.id}/pictures`);
  await s.owner("DELETE", "/pictures");
  expect((await s.fetchAll())[1]).toMatch(
    /phone A: 2 pictures, 1 log \(0\.0 MB\), for training, for an AI service only if the owner says so$/,
  );
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`]);
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`))).not.toContain("split.jsonl");
});

it("moves a phone's pictures when it is only for testing from now on, and says that it's no fair test", async () => {
  const s = await ready();
  await s.fetchAll();
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  const [line] = await s.fetchAll();
  expect(line).toMatch(
    /phone A: [^·]*, for training, [^·]* · phone B: [^·]*, only for testing, [^·]* · training and testing with the/,
  );
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`, `test-only/2026-12-23-${s.id}`]);
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`)).filter((f) => f.includes("-B-"))).toEqual([]);
  // Once is enough.
  expect(await s.fetchAll()).toEqual(["Nothing new."]);
  await s.owner("PATCH", `/phones/${s.a.id}`, { testOnly: true });
  expect((await s.fetchAll())[0]).not.toContain("training");
  expect(s.folders()).toEqual([`test-only/2026-12-23-${s.id}`]);
});

it("follows what was deleted of one phone, also when nothing of an evening is left", async () => {
  const s = await ready();
  const [line] = await s.fetchAll();
  await s.owner("DELETE", `/phones/${s.b.id}/pictures`);
  expect((await s.fetchAll())[0]).not.toContain("phone B");
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`)).filter((f) => f.includes("-B-"))).toEqual([]);
  // The phone's own user, while the evening could still get more: that doesn't wait.
  s.clock.now -= 4 * HOUR;
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
  expect(await s.fetchAll()).toEqual([
    expect.stringMatching(/^Deleted on the server, and now here too: 2026-12-2.* phone A/),
    "Nothing new.",
  ]);
  expect(line).toContain("phone B");
  expect(s.folders()).toEqual([]);
  expect(readFileSync(join(s.to, "summary.txt"), "utf8").trim()).toBe("");
  expect(await s.fetchAll()).toEqual(["Nothing new."]);
});

it("deletes at once what someone deleted from an evening that is still going on", async () => {
  const s = await ready();
  s.clock.now -= 2 * HOUR;
  await s.fetchAll({ going: true });
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.b.key}`);
  expect((await s.fetchAll())[0]).toMatch(/phone A: 2 pictures, 1 log [^·]*$/);
  await s.send(s.a.key);
  expect((await s.fetchAll())[0]).toContain("can still get more");
});

it.each([
  ["one evening", (s: Awaited<ReturnType<typeof ready>>) => `/evenings/${s.id}`],
  ["everything", () => "/pictures"],
])("keeps the copy when the owner deletes %s, which can be to make room, until he asks for that", async (_, path) => {
  const s = await ready();
  await s.fetchAll();
  await s.owner("DELETE", path(s));
  for (let i = 0; i < 2; i++)
    expect(await s.fetchAll()).toEqual([expect.stringContaining("The owner deleted this evening"), "Nothing new."]);
  expect(s.folders()).toHaveLength(1);
  expect((await s.fetchAll({ deleteCopies: true }))[0]).toContain("now here too");
  expect(s.folders()).toEqual([]);
});

/** What is here of an evening: the pictures and logs, and the phones in the lists. */
const here = (s: Awaited<ReturnType<typeof ready>>) => {
  const dir = join(s.to, "training", `2026-12-23-${s.id}`);
  const names = readdirSync(dir).filter((f) => f.endsWith(".jpg") || f.startsWith("log-"));
  const listed = ["pictures.jsonl", "logs.jsonl"].flatMap((f) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { phone: string }).phone),
  );
  return [names.map((f) => /-([A-Z])[-.]/.exec(f)![1]).join(""), listed.join("")];
};

it.each([
  ["the owner deleted the rest to make room", (s: Awaited<ReturnType<typeof ready>>) => s.owner("DELETE", "/pictures")],
  [
    "the server lost something else",
    async (s: Awaited<ReturnType<typeof ready>>) => {
      const [file] = readdirSync(join(s.base, "training", "pictures"));
      rmSync(join(s.base, "training", "pictures", file!));
      await s.send(s.b.key, { age: 7 * HOUR });
    },
  ],
])("also deletes here what someone deleted, when after that %s", async (_, then) => {
  const s = await ready();
  await s.fetchAll();
  expect(here(s)).toEqual(["AABA", "AABA"]);
  // Phone A: that one was first, so on the server the other one is called A now.
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
  await then(s);
  const said = await s.fetchAll();
  expect(said[0]).toMatch(/^Phone A was deleted on the server, and now here too: /);
  expect(said[1]).toMatch(/still here|the copy here stays/);
  expect(said[1]).toMatch(
    / · 1 game · phone B: 1 picture, no log, for training, for an AI service only if the owner says so$/,
  );
  expect(here(s)).toEqual(["B", "B"]);
  expect(readFileSync(join(s.to, "summary.txt"), "utf8")).not.toContain("phone A");
  // Once is enough, and nothing more goes.
  expect(await s.fetchAll()).toEqual([said[1], "Nothing new."]);
  expect(here(s)).toEqual(["B", "B"]);
});

it("keeps what a phone saved after it had deleted everything, when that is what is here", async () => {
  const s = await ready();
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
  await s.send(s.a.key);
  s.clock.now += 7 * HOUR;
  await s.fetchAll();
  await s.owner("DELETE", "/pictures");
  expect((await s.fetchAll()).filter((line) => line.startsWith("Phone"))).toEqual([]);
  expect(readdirSync(join(s.to, "training"))).toHaveLength(2);
});

it("deletes the copy when nothing is left after someone's delete, and says when it can't find a single picture", async () => {
  const s = await ready();
  await s.fetchAll();
  const { pictures } = (await s.owner("GET", `/evenings/${s.id}`)).json<{ pictures: { id: string }[] }>();
  await s.owner("DELETE", `/pictures/${pictures[0]!.id}`);
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.b.key}`);
  await s.owner("DELETE", `/evenings/${s.id}`);
  const said = await s.fetchAll();
  expect(said.slice(0, 2)).toEqual([
    expect.stringContaining("single pictures of this evening were deleted on the server, and are still here"),
    expect.stringMatching(/^Phone B was deleted/),
  ]);
  expect(here(s)).toEqual(["AAA", "AAA"]);

  // Only that phone was in the copy: another one came after it.
  const other = await ready();
  await other.ask("DELETE", "/phone/pictures", `Bearer ${other.b.key}`);
  await other.fetchAll();
  await other.send(other.b.key, { age: HOUR });
  await other.ask("DELETE", "/phone/pictures", `Bearer ${other.a.key}`);
  await other.owner("DELETE", "/pictures");
  expect(await other.fetchAll()).toEqual([expect.stringMatching(/^Phone A was deleted/), "Nothing new."]);
  expect(other.folders()).toEqual([]);
  expect(await other.fetchAll()).toEqual(["Nothing new."]);
});

it("keeps its copy when the server lost a part of it, or all of it", async () => {
  const s = await ready();
  await s.fetchAll();
  const copy = () => readdirSync(join(s.to, "training", `2026-12-23-${s.id}`));
  const before = copy();
  const dir = join(s.base, "training");
  const [first, second] = readdirSync(join(dir, "pictures"));
  // Gone from the disk, while it is still in the list; and then after a start, when it isn't.
  rmSync(join(dir, "pictures", first!));
  await s.send(s.a.key, { age: 7 * HOUR });
  expect(await s.fetchAll()).toEqual([expect.stringContaining("has lost something"), "Nothing new."]);
  rmSync(join(dir, "pictures", second!));
  await s.stop();
  const again = async () => {
    const other = await start({ dir: s.base, now: s.clock.now });
    await other.app.listen({ port: 0, host: "127.0.0.1" });
    const server = `http://127.0.0.1:${(other.app.server.address() as AddressInfo).port}`;
    return { other, said: await s.fetchAll({ server }) };
  };
  const { other, said } = await again();
  expect(said).toEqual([expect.stringContaining("has lost something"), "Nothing new."]);
  await other.stop();
  rmSync(dir, { recursive: true });
  expect((await again()).said).toEqual([expect.stringContaining("nobody deleted it there"), "Nothing new."]);
  expect(copy()).toEqual(before);
});

it("keeps its copy when the server lost a part of a log", async () => {
  const s = await ready();
  await s.fetchAll();
  const [part] = readdirSync(join(s.base, "training", "logs"));
  await s.sendLog(s.a.key, [frame(START + 1)], { age: 7 * HOUR });
  rmSync(join(s.base, "training", "logs", part!));
  expect(await s.fetchAll()).toEqual([expect.stringContaining("has lost something"), "Nothing new."]);
});

it("waits until an evening can't get more, unless it is asked for", async () => {
  const s = await ready();
  s.clock.now -= 2 * HOUR;
  expect(await s.fetchAll()).toEqual([expect.stringContaining("can still get more"), "Nothing new."]);
  expect((await s.overview()).evenings[0]!.downloaded).toBe("no");
  expect(await s.fetchAll({ going: true })).toHaveLength(2);
});

it("only takes the code in a header, on a safe connection, and says what is wrong", async () => {
  const s = await ready();
  for (const auth of [undefined, "Code wrong", `Bearer ${s.a.key}`])
    expect((await s.ask("GET", `/evenings/${s.id}/file`, auth)).statusCode).toBe(401);
  expect((await s.ask("GET", `/evenings/${s.id}/file?code=${CODE}`)).statusCode).toBe(401);
  expect((await s.owner("GET", "/evenings/nope/file")).statusCode).toBe(404);
  await expect(s.fetchAll({ code: "not-the-code-of-this-server" })).rejects.toThrow("isn't its code");
  const asked = vi.spyOn(globalThis, "fetch");
  cleanup.push(() => asked.mockRestore());
  await expect(s.fetchAll({ server: "http://knurl.example.com" })).rejects.toThrow("https://");
  expect(asked).not.toHaveBeenCalled();
  await s.fetchAll();
  for (const [url, o] of asked.mock.calls) {
    expect(urlOf(url)).not.toContain(CODE);
    expect(o).toMatchObject({ redirect: "manual" });
  }
});

it("never says anything from the file with the code, whatever else is in it", async () => {
  const s = await ready();
  for (const code of [`${CODE}\nnote`, `# my code\n${CODE}`, `${CODE} `, "short", ""]) {
    const error = await s.fetchAll({ code }).then(
      () => "",
      (e: unknown) => String(e),
    );
    expect(error).toContain("only the code");
    for (const part of [CODE, "note", "my code", "short"]) expect(error).not.toContain(part);
  }
});

/** A server that isn't Knurl's, or has been taken over. */
async function other(answer: (url: string) => { status?: number; headers?: Record<string, string>; body?: object }) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url!);
    const { status = 200, headers = {}, body = {} } = answer(req.url!);
    res.writeHead(status, headers).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => void server.close());
  return { asked, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

it("lets no server choose what is deleted here", async () => {
  const s = await ready();
  await s.fetchAll();
  const to = join(s.to, "deep");
  mkdirSync(join(s.to, "photos"));
  const evening = {
    version: 1,
    from: START,
    to: START,
    files: 1,
    removed: 0,
    pictures: 1,
    testOnly: false,
    going: false,
  };
  for (const id of ["x/../../photos", "../photos", "", "123", "aaaaaaaaaaaa/..", 5, null])
    for (const body of [
      { evenings: [{ ...evening, id }], gone: [] },
      { evenings: [], gone: [{ id, copies: true }] },
    ]) {
      const { address, asked } = await other(() => ({ body }));
      await expect(s.fetchAll({ server: address, to }), String(id)).rejects.toThrow("list isn't right");
      expect(asked).toHaveLength(1);
    }
  expect(existsSync(join(s.to, "photos"))).toBe(true);
  expect(existsSync(to)).toBe(false);
});

it("follows no redirect, and says what is wrong with the address", async () => {
  const s = await ready();
  const { address } = await other(() => ({ status: 302, headers: { location: `${s.server}/api/training/` } }));
  await expect(s.fetchAll({ server: address })).rejects.toThrow("sends this on to another address");
  await expect(s.fetchAll({ server: "http://127.0.0.1:1" })).rejects.toThrow("127.0.0.1:1 doesn't answer");
});

it("throws away what a run that was stopped left behind, and nothing of someone else", async () => {
  const s = await ready();
  mkdirSync(join(s.to, ".part-0123456789ab", "training"), { recursive: true });
  writeFileSync(join(s.to, ".part-0123456789ab", "training", "a.jpg"), "a picture");
  for (const name of ["summary.txt.part", "film.part", ".part-of-something"]) writeFileSync(join(s.to, name), "");
  await s.fetchAll();
  expect(
    readdirSync(s.to)
      .filter((name) => name.includes("part"))
      .sort(),
  ).toEqual([".part-of-something", "film.part"]);
});

it("doesn't count a look at the headers as a download", async () => {
  const s = await ready();
  const res = await s.app.inject({
    method: "HEAD",
    url: `/api/training/evenings/${s.id}/file`,
    headers: { authorization: `Code ${CODE}` },
  });
  expect(res.statusCode).toBe(404);
  expect((await s.overview()).evenings[0]!.downloaded).toBe("no");
});

it("never saves in a git repository", async () => {
  const s = await ready();
  mkdirSync(join(s.to, ".git"));
  const to = join(s.to, "deep", "down");
  await expect(s.fetchAll({ to })).rejects.toThrow("git repository");
  expect(existsSync(to)).toBe(false);
});

it("keeps what it had when a download is cut off, or has a file that doesn't belong there", async () => {
  const s = await ready();
  await s.fetchAll();
  await s.send(s.a.key, { age: 7 * HOUR });
  const real = globalThis.fetch;
  let change = (file: Buffer): Buffer => file;
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
    const res = await real(...args);
    if (!urlOf(args[0]).endsWith("/file")) return res;
    return new Response(new Uint8Array(change(Buffer.from(await res.arrayBuffer()))), { headers: res.headers });
  });
  cleanup.push(() => asked.mockRestore());
  const now = () => readdirSync(join(s.to, "training", `2026-12-23-${s.id}`)).length;
  const before = now();
  const swap = (from: string, to: string) => (file: Buffer) =>
    Buffer.from(file.toString("latin1").replaceAll(from, to), "latin1");
  for (const [broken, why] of [
    [(f: Buffer) => f.subarray(0, -100), "isn't whole"],
    [swap("Training pictures", "Draining pictures"), "isn't whole"],
    [swap("training/2026-", "../../../2026-"), "isn't expected"],
    [swap(`${s.id}/0001-game1-turn00-A-dart.jpg`, `${s.id}/0001-game1-turn00-A-dart.exe`), "isn't expected"],
    [swap(`2026-12-23-${s.id}`, "2026-12-23-aaaaaaaaaaaa"), "isn't expected"],
  ] as const) {
    change = broken;
    await expect(s.fetchAll()).rejects.toThrow(why);
    expect(now()).toBe(before);
  }
  change = (f) => f;
  expect(await s.fetchAll()).toHaveLength(2);
  expect(now()).toBe(before + 1);
});

it("goes on with the others when one evening fails, follows deletes first, and says which one it was", async () => {
  const s = await ready();
  await s.fetchAll();
  // Another evening that fails, and one that is deleted on the server.
  await s.send(s.b.key, { room: "OTHER2", game: "g_other" });
  s.clock.now += 7 * HOUR;
  const broken = (await s.overview()).evenings.find((e) => e.id !== s.id)!.id;
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
  const real = globalThis.fetch;
  const order: string[] = [];
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
    order.push(urlOf(args[0]));
    return urlOf(args[0]).includes(broken) ? Promise.resolve(new Response(null, { status: 413 })) : real(...args);
  });
  cleanup.push(() => asked.mockRestore());
  // This phone's pictures are from the evening that the script has.
  await expect(s.fetchAll()).rejects.toThrow(
    new RegExp(`^1 evening went wrong:\\n2026-12-2\\d .*: The server answered 413`),
  );
  expect(order.some((url) => url.includes(s.id))).toBe(true);
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`]);
  expect(readdirSync(join(s.to, s.folders()[0]!)).filter((name) => /-A-|-A\./.test(name))).toHaveLength(1);
  for (const file of ["visitors-allowed.txt", "summary.txt"]) expect(existsSync(join(s.to, file)), file).toBe(true);
  asked.mockRestore();
  await s.fetchAll();
  expect(s.folders()).toHaveLength(2);
});

it("leaves an evening on the server that somebody wants to skip, and only takes what was deleted out of one that is here", async () => {
  const s = await ready();
  await s.send(s.b.key, { room: "OTHER2", game: "g_other" });
  s.clock.now += 7 * HOUR;
  const other = (await s.overview()).evenings.find((e) => e.id !== s.id)!.id;
  const said = await s.fetchAll({ skip: [other] });
  expect(said.filter((line) => line.includes("skipped"))).toEqual([expect.stringContaining(other)]);
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`]);
  expect((await s.overview()).evenings.find((e) => e.id === other)!.downloaded).toBe("no");
  const of = (letter: string) =>
    readdirSync(join(s.to, s.folders()[0]!)).filter((name) => name.includes(`-${letter}-`)).length;
  // What somebody deleted goes, also from the one that is here. In a new download the other phone would be called A.
  await s.ask("DELETE", "/phone/pictures", `Bearer ${s.a.key}`);
  await s.fetchAll({ skip: [`2026-12-23-${s.id}`, other] });
  expect([of("A"), of("B")]).toEqual([0, 1]);
  // One picture that the owner deleted of his own evening: every time, for as long as it can still be here.
  const { pictures } = (await s.owner("GET", `/evenings/${s.id}`)).json<{ pictures: { id: string }[] }>();
  await s.send(s.b.key, { age: 14 * HOUR });
  await s.owner("DELETE", `/pictures/${pictures[0]!.id}`);
  for (let i = 0; i < 3; i++)
    expect((await s.fetchAll({ skip: [s.id, other] })).filter((line) => line.includes("single pictures"))).toHaveLength(
      1,
    );
  // Nothing at all is fetched when it isn't clear what to skip.
  await expect(s.fetchAll({ skip: [other.slice(1)] })).rejects.toThrow("isn't an evening");
  await expect(s.fetchAll({ skip: ["0123456789ab"] })).rejects.toThrow("There is no evening 0123456789ab");
  expect(s.folders()).toHaveLength(1);
  // One that is deleted on the server meanwhile is no mistake.
  await s.owner("DELETE", `/evenings/${other}`);
  expect((await s.fetchAll({ skip: [other] })).at(-1)).toMatch(/^1 new or changed/);
  expect([s.folders().length, of("A"), of("B")]).toEqual([1, 1, 0]);
  expect((await s.fetchAll({ skip: [s.id] })).join()).not.toContain("single pictures");
});

it("has a name for the 27th phone", async () => {
  const s = await ready();
  for (let n = 0; n < 25; n++) await s.send((await s.addPhone()).key, { age: 7 * HOUR });
  await s.fetchAll();
  const names = readdirSync(join(s.to, s.folders()[0]!)).filter((name) => /-(Z|AA)-/.test(name));
  expect(names).toEqual([expect.stringContaining("-Z-"), expect.stringContaining("-AA-")]);
});

it("reads a file with several evenings", async () => {
  const s = await ready();
  await s.send(s.a.key);
  const { url } = (await s.owner("POST", "/download")).json<{ url: string }>();
  const names = [...unzip((await s.app.inject({ url })).rawPayload).keys()];
  expect(names.filter((n) => n.endsWith("visits.jsonl"))).toHaveLength(2);
});

it("runs from the command line, with the code from a file", async () => {
  const s = await ready();
  const codeFile = join(s.to, "code.txt");
  writeFileSync(codeFile, `${CODE}\n`);
  const run = async (...args: string[]) =>
    promisify(execFile)(process.execPath, [join(import.meta.dirname, "fetch-evenings.ts"), ...args]).then(
      ({ stdout }) => stdout,
      (e: { code: number; stderr: string }) => `${e.code} ${e.stderr}`,
    );
  const to = join(s.to, "evenings");
  expect(await run("--server", s.server, "--code-file", codeFile, "--to", to)).toMatch(/2 games.*\n1 new or changed/);
  expect(await run("--server", s.server)).toMatch(/^1 It takes --server/m);
  const held = ["--server", s.server, "--code-file", codeFile, "--to", join(s.to, "held")];
  expect(await run(...held, "--skip", s.id)).toMatch(/skipped.*\nNothing new/);
});
