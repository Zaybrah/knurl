import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

it("follows what was deleted on the server, but leaves an evening that is gone to a person", async () => {
  const s = await ready();
  const [line] = await s.fetchAll();
  await s.owner("DELETE", `/phones/${s.b.id}/pictures`);
  expect((await s.fetchAll())[0]).not.toContain("phone B");
  expect(readdirSync(join(s.to, "training", `2026-12-23-${s.id}`)).filter((f) => f.includes("-B-"))).toEqual([]);
  await s.owner("DELETE", `/evenings/${s.id}`);
  const said = await s.fetchAll();
  expect(said).toEqual([
    expect.stringContaining(`Deleted on the server, but still in this folder: ${line!.slice(0, 22)}`),
    "Nothing new.",
  ]);
  expect(s.folders()).toHaveLength(1);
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
  await expect(s.fetchAll({ code: "wrong" })).rejects.toThrow("isn't its code");
  const asked = vi.spyOn(globalThis, "fetch");
  cleanup.push(() => asked.mockRestore());
  await expect(s.fetchAll({ server: "http://knurl.example.com" })).rejects.toThrow("https://");
  expect(asked).not.toHaveBeenCalled();
  await s.fetchAll();
  for (const [url, o] of asked.mock.calls) {
    expect(urlOf(url)).not.toContain(CODE);
    expect(o).toMatchObject({ redirect: "error" });
  }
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
