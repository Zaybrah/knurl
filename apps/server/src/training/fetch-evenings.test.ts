import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { fetchEvenings, unzip } from "./fetch-evenings";
import { cleanup, CODE, HOUR, START, start } from "./test-server";

const frame = (t: number, ms = 90) => ({ t, type: "frame", ms, board: true, tips: [] });

/** A server on a real port, an evening on it that is over, and an empty folder to fetch to. */
async function ready() {
  const s = await start();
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
    ["training", "test-only"].flatMap((kind) => readdirSync(join(to, kind)).map((f) => `${kind}/${f}`));
  return { ...s, a, b, server, to, fetchAll, folders, id: (await s.overview()).evenings[0]!.id };
}
const urlOf = (asked: Parameters<typeof fetch>[0]) => (asked instanceof Request ? asked.url : asked.toString());
/** The clock on this computer, because the time zone can be any. */
const at = (t: number) => new Date(t).toTimeString().slice(0, 5);

it("fetches an evening once, says what is in it, and fetches it again when something changed", async () => {
  const s = await ready();
  const said = await s.fetchAll();
  expect(said[0]).toMatch(
    new RegExp(
      `^2026-12-2[34] ${at(START)}-${at(START)} · 2 games · phone A: 2 pictures, 1 log \\(0\\.0 MB\\), for training · phone B: 1 picture, no log, for training$`,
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

  expect(await s.fetchAll()).toEqual(["Nothing new."]);
  await s.sendLog(s.b.key, [frame(START, 91)], { age: 7 * HOUR });
  expect((await s.fetchAll())[0]).toContain("phone B: 1 picture, 1 log");
  // Now only for testing: it isn't in the other folder any more.
  await s.owner("PATCH", `/evenings/${s.id}`, { testOnly: true });
  expect((await s.fetchAll())[0]).toMatch(/for testing.*for testing$/);
  expect(s.folders()).toEqual([`test-only/2026-12-23-${s.id}`]);
  expect(readdirSync(s.to).filter((f) => f.includes("part"))).toEqual([]);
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
  expect(s.folders()).toEqual(before);
});

it("says that a mark didn't reach a copy that the server can't replace", async () => {
  const s = await ready();
  await s.fetchAll();
  const [file] = readdirSync(join(s.base, "training", "pictures"));
  rmSync(join(s.base, "training", "pictures", file!));
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  const said = await s.fetchAll();
  expect(said[0]).toContain("has lost something");
  expect(said[1]).toContain("only for testing has changed");
});

it("takes the split away with the only phone for testing", async () => {
  const s = await ready();
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  await s.fetchAll();
  expect(s.folders()).toHaveLength(2);
  await s.owner("DELETE", `/phones/${s.b.id}/pictures`);
  await s.owner("DELETE", "/pictures");
  expect((await s.fetchAll())[1]).toMatch(/phone A: 2 pictures, 1 log \(0\.0 MB\), for training$/);
  expect(s.folders()).toEqual([`training/2026-12-23-${s.id}`]);
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`))).not.toContain("split.jsonl");
});

it("moves a phone's pictures when it is only for testing from now on, and says that it's no fair test", async () => {
  const s = await ready();
  await s.fetchAll();
  await s.owner("PATCH", `/phones/${s.b.id}`, { testOnly: true });
  const [line] = await s.fetchAll();
  expect(line).toMatch(
    /phone A: [^·]*, for training · phone B: [^·]*, only for testing · training and testing with the/,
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
  expect(said[1]).toMatch(/ · 1 game · phone B: 1 picture, no log, for training$/);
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
});
