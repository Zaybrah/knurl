import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ServerMessage } from "@knurl/protocol";
import { expect, it } from "vitest";
import { fakeJpeg } from "./fake-jpeg";
import { fetchEvenings } from "./fetch-evenings";
import { cleanup, CODE, HOUR, START, start } from "./test-server";

type Server = Awaited<ReturnType<typeof start>>;
type Welcome = Extract<ServerMessage, { type: "welcome" }>;

const YEAR = 365 * 24 * HOUR;
const MB = 1e6;
const asking = (options: Parameters<typeof start>[0] = {}) => start({ visitors: { maxBytes: 50 * MB }, ...options });
const newKey = () => randomBytes(32).toString("base64url");
/** As the page cuts it out: the double ring is 58% of the picture. */
const around = (part = 0.58, side = 1080) => {
  const [middle, half] = [side / 2, (part * side) / 2];
  const at = (x: number, y: number) => ({ x: middle + x, y: middle + y, confidence: 0.9 });
  return [at(0, -half), at(0, half), at(-half, 0), at(half, 0)];
};

const change = (s: Server, work: (db: DatabaseSync) => void) => {
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  work(db);
  db.close();
};

/** A device that joins a room. */
async function joinRoom(s: Server, role: "camera" | "remote" = "camera", room = "ROOM22"): Promise<Welcome> {
  const ws = await s.app.injectWS("/ws");
  cleanup.push(() => ws.terminate());
  return new Promise((done) => {
    ws.on("message", (data: Buffer) => {
      const m = JSON.parse(data.toString()) as ServerMessage;
      if (m.type === "welcome") done(m);
    });
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room, role }));
  });
}

const sayYes = (s: Server, key: string, clientId: string, { room = "ROOM22", address = "" } = {}) =>
  s.ask("POST", "/phones/visitor", undefined, { key, room, clientId }, address);

/** A visitor's phone that said yes, and is the camera in the room. */
async function visitor(s: Server, at: { room?: string; address?: string } = {}) {
  const key = newKey();
  const { clientId } = await joinRoom(s, "camera", at.room);
  const res = await sayYes(s, key, clientId, at);
  expect(res.statusCode).toBe(201);
  const send = async (info: Parameters<Server["send"]>[1] = {}, jpeg?: Uint8Array) =>
    (await s.send(key, { board: around(), ...info }, jpeg)).statusCode;
  return { key, clientId, ...res.json<{ id: number; deletes: number }>(), send };
}

interface Visitors {
  used: number;
  max: number;
  evenings: { id: string; version: number; pictures: number; phones: number[]; testOnly: boolean }[];
  phones: { id: number; testOnly: boolean }[];
}
const list = async (s: Server) =>
  (await s.owner("GET", "/")).json<Awaited<ReturnType<Server["overview"]>> & { visitors?: Visitors }>();

it("tells only a camera that it may ask, and only when the server asks", async () => {
  const s = await asking();
  expect((await joinRoom(s)).asksPictures).toEqual({ room: true });
  expect(await joinRoom(s, "remote")).not.toHaveProperty("asksPictures");
  const off = await start();
  const { clientId, ...welcome } = await joinRoom(off);
  expect(welcome).not.toHaveProperty("asksPictures");
  expect((await sayYes(off, newKey(), clientId)).statusCode).toBe(404);
  expect(await list(off)).not.toHaveProperty("visitors");
});

it("lets a phone in that is the camera in a room, and takes the same key for the same phone", async () => {
  const s = await asking();
  const { clientId } = await joinRoom(s);
  const remote = await joinRoom(s, "remote");
  const key = newKey();
  for (const [id, room] of [
    [remote.clientId, "ROOM22"],
    [clientId, "OTHER2"],
    ["c_nobody", "ROOM22"],
  ] as const)
    expect((await sayYes(s, key, id, { room })).statusCode, `${id} in ${room}`).toBe(409);
  expect((await sayYes(s, "short", clientId)).statusCode).toBe(400);

  const first = await sayYes(s, key, clientId, { room: "room22" });
  expect(first.statusCode).toBe(201);
  // The number too: what waits on the phone was made with it.
  expect((await sayYes(s, key, clientId)).json()).toEqual(first.json());
  // What the owner turned on stays his.
  const own = await s.addPhone();
  expect((await sayYes(s, own.key, clientId)).statusCode).toBe(403);
  expect((await list(s)).phones.map((p) => p.id)).toEqual([own.id]);
});

it("takes only the square around the board, in a room where the phone was the camera", async () => {
  const s = await asking();
  const v = await visitor(s);
  expect(await v.send()).toBe(201);
  expect(await v.send({ why: "no-board", board: null })).toBe(400);
  // The board as it is in the whole view.
  expect(await v.send({ board: around(0.3) })).toBe(400);
  // From the side the ring is as high as ever, and less wide.
  const [top, bottom, left, right] = around();
  const narrow = [top!, bottom!, { ...left!, x: 440 }, { ...right!, x: 640 }];
  expect(await v.send({ board: narrow })).toBe(201);
  expect(await v.send({}, fakeJpeg(1080, 800))).toBe(400);
  expect(await v.send({}, fakeJpeg(1080, 1080, { scans: [new Array<number>(600_000).fill(1)] }))).toBe(400);

  const elsewhere = { room: "OTHER2", game: "g_other" };
  expect(await v.send(elsewhere)).toBe(410);
  const there = await joinRoom(s, "camera", "OTHER2");
  await sayYes(s, v.key, there.clientId, { room: "OTHER2" });
  expect(await v.send(elsewhere)).toBe(201);
  // For its user it changes the game of everybody in the room.
  const test = { room: "ROOM22", clientId: v.clientId, on: true };
  expect((await s.ask("POST", "/test-evening", `Bearer ${v.key}`, test)).statusCode).toBe(403);
});

it("keeps what is from visitors apart, also in the same room at the same time", async () => {
  const s = await asking();
  const own = await s.addPhone();
  const v = await visitor(s);
  await s.send(own.key);
  await v.send();
  await v.send();
  await s.sendLog(v.key, [{ t: START, type: "frame", ms: 90, board: true, tips: [] }]);
  const { evenings, phones, visitors } = await list(s);
  expect(evenings.map((e) => [e.pictures, e.phones, e.testOnly])).toEqual([[1, [own.id], false]]);
  expect(phones.map((p) => p.id)).toEqual([own.id]);
  expect(visitors!.evenings).toMatchObject([{ pictures: 2, phones: [v.id], testOnly: true }]);
  // For a version that doesn't know visitors: both marks keep them out of training.
  expect(visitors!.phones).toMatchObject([{ id: v.id, testOnly: true }]);
  const [{ id }] = visitors!.evenings as [Visitors["evenings"][number]];
  expect((await s.owner("PATCH", `/evenings/${id}`, { testOnly: false })).statusCode).toBe(409);
  expect((await s.owner("PATCH", `/phones/${v.id}`, { testOnly: false })).statusCode).toBe(404);

  // Everything is everything of the owner's phones, unless he says visitors.
  const names = [...(await s.unzipped()).keys()].filter((n) => n.endsWith(".jpg"));
  expect(names).toHaveLength(1);
  const { url } = (await s.owner("POST", "/download?whose=visitors")).json<{ url: string }>();
  expect(
    (await s.app.inject({ url })).rawPayload.toString("latin1").match(/visitors\/[^/]+\/\w+-game1-/g),
  ).toBeTruthy();

  // Deleting the visitors' evening leaves what the owner's phone still sends of that time.
  await s.owner("DELETE", `/evenings/${id}`);
  expect((await s.send(own.key)).statusCode).toBe(201);
  expect(await v.send()).toBe(410);
  s.clock.now += HOUR;
  expect(await v.send()).toBe(201);
  await s.owner("DELETE", "/pictures");
  expect(await list(s)).toMatchObject({ evenings: [], visitors: { evenings: [{ pictures: 1 }] } });
  await s.send(own.key);
  await s.owner("DELETE", "/pictures?whose=visitors");
  expect(await list(s)).toMatchObject({ evenings: [{ pictures: 1 }], visitors: { evenings: [] } });
});

it("lets the owner say that he looked at an evening, until another picture comes in", async () => {
  const s = await asking();
  const v = await visitor(s);
  await v.send();
  const evening = async () => (await list(s)).visitors!.evenings[0]!;
  const { id } = await evening();
  const look = async (body: object) => (await s.owner("PATCH", `/evenings/${id}`, body)).statusCode;
  const { version, ...about } = (await s.owner("GET", `/evenings/${id}`)).json<{ version: number }>();
  expect(about).toMatchObject({ from: START, to: START, visitors: { use: "not-yet" } });
  // One that he can't have seen.
  s.clock.now += HOUR;
  await v.send();
  expect(await look({ use: "training", version })).toBe(409);
  expect(await look({ use: "training" })).toBe(409);
  expect(await evening()).toMatchObject({ use: "not-yet", testOnly: true });
  expect(await look({ use: "training", version: (await evening()).version })).toBe(204);
  expect(await evening()).toMatchObject({ use: "training", testOnly: false, testPhones: [] });
  await s.sendLog(v.key, [{ t: START, type: "frame", ms: 90, board: true, tips: [] }]);
  expect(await evening()).toMatchObject({ use: "training" });
  await v.send();
  expect(await evening()).toMatchObject({ use: "not-yet", testOnly: true });
  // With another score it isn't what he looked at any more. The game that is on is the second one.
  await v.send({ game: "g_second" });
  expect(await look({ use: "training", version: (await evening()).version })).toBe(204);
  const ws = await s.app.injectWS("/ws");
  cleanup.push(() => ws.terminate());
  ws.send(JSON.stringify({ type: "hello", protocol: 4, room: "ROOM22", role: "remote" }));
  ws.send(JSON.stringify({ type: "throw", dart: { segment: "T20" } }));
  await expect.poll(evening).toMatchObject({ use: "not-yet", testOnly: true });

  await s.send((await s.addPhone()).key);
  const own = (await list(s)).evenings[0]!;
  expect((await s.owner("PATCH", `/evenings/${own.id}`, { use: "training", version: 1 })).statusCode).toBe(404);
});

/** Evenings of visitors, by when they began, and what the owner can do with them. */
function chosen(s: Server) {
  const evenings = async () =>
    [...((await list(s)).visitors?.evenings ?? [])].reverse() as (Visitors["evenings"][number] &
      Record<"use", string>)[];
  return {
    evenings,
    uses: async () => (await evenings()).map((e) => e.use),
    choose: async (n: number, use: string) => {
      const { id, version } = (await evenings())[n]!;
      return (await s.owner("PATCH", `/evenings/${id}`, { use, version })).statusCode;
    },
    download: async (n: number) =>
      [...(await s.unzipped((await evenings())[n]!.id)).keys()].filter((f) => f.endsWith(".jpg")),
  };
}

it("keeps all of a phone out of the training once one of its evenings is for testing", async () => {
  const s = await asking();
  const { evenings, uses, choose, download } = chosen(s);
  const v = await visitor(s);
  await v.send();
  s.clock.now += 8 * HOUR;
  await v.send();
  expect(await choose(0, "training")).toBe(204);
  expect(await choose(1, "testing")).toBe(204);
  expect(await uses()).toEqual(["not-yet", "testing"]);
  expect((await list(s)).visitors!.phones).toMatchObject([{ id: v.id, tests: true }]);
  expect(await choose(0, "training")).toBe(403);
  expect(await download(0)).toEqual([expect.stringMatching(/^visitors\//)]);
  expect(await download(1)).toEqual([expect.stringMatching(/^test-only\//)]);
  // Another picture has to be looked at for people. Another score is no matter.
  await v.send({ game: "g_second" });
  expect(await uses()).toEqual(["not-yet", "not-yet"]);
  expect(await choose(1, "training")).toBe(403);
  expect(await choose(1, "testing")).toBe(204);
  const ws = await s.app.injectWS("/ws");
  cleanup.push(() => ws.terminate());
  const { version } = (await evenings())[1]!;
  ws.send(JSON.stringify({ type: "hello", protocol: 4, room: "ROOM22", role: "remote" }));
  ws.send(JSON.stringify({ type: "throw", dart: { segment: "T20" } }));
  await expect.poll(async () => (await evenings())[1]!.version).toBeGreaterThan(version);
  expect(await uses()).toEqual(["not-yet", "testing"]);

  // Back to training: then its other evenings have to be chosen again, because wrong scores are still in them.
  expect(await choose(0, "testing")).toBe(204);
  expect(await choose(1, "training")).toBe(204);
  expect(await uses()).toEqual(["not-yet", "training"]);
  // As long as nobody downloaded it, it can go back.
  expect(await choose(1, "testing")).toBe(204);
  expect(await choose(1, "training")).toBe(204);
  expect(await download(1)).toEqual([expect.stringMatching(/^training\//), expect.stringMatching(/^training\//)]);
  expect([await choose(1, "testing"), await choose(0, "testing")]).toEqual([403, 403]);
  const { visitors } = (await s.owner("GET", `/evenings/${(await evenings())[0]!.id}`)).json<{ visitors: object }>();
  expect(visitors).toMatchObject({
    use: "not-yet",
    test: false,
    tests: [],
    trained: [{ phone: v.id, at: s.clock.now }],
  });
});

it("leaves only Not yet for an evening with a phone for testing and one that was for training", async () => {
  const s = await asking();
  const { uses, choose, download } = chosen(s);
  const [v, w] = [await visitor(s, { room: "OTHER2" }), await visitor(s)];
  await v.send({ room: "OTHER2", game: "g_other" });
  s.clock.now += HOUR;
  await w.send();
  s.clock.now += HOUR;
  const there = await joinRoom(s, "camera", "OTHER2");
  await sayYes(s, w.key, there.clientId, { room: "OTHER2" });
  expect(await choose(1, "training")).toBe(204);
  await download(1);
  expect(await choose(0, "testing")).toBe(204);
  // Its log alone is enough: nobody looks at that one.
  await s.sendLog(w.key, [{ t: START, type: "frame", ms: 90, board: true, tips: [] }], {
    room: "OTHER2",
    game: "g_other",
  });
  expect(await uses()).toEqual(["not-yet", "training"]);
  expect([await choose(0, "training"), await choose(0, "testing")]).toEqual([403, 403]);
});

it("keeps a phone for testing out of the training when an older version ran in between", async () => {
  const s = await asking();
  const { evenings, uses, choose } = chosen(s);
  const [v, w] = [await visitor(s), await visitor(s, { room: "OTHER2" })];
  await v.send();
  await w.send({ room: "OTHER2", game: "g_other" });
  s.clock.now += 8 * HOUR;
  await v.send();
  const all = await evenings();
  const at = all.findIndex((e) => e.phones[0] === w.id);
  const first = all.findIndex((e, i) => e.phones[0] === v.id && i < 2);
  expect(await choose(first, "testing")).toBe(204);
  const old = (sql: string, ...values: (string | number)[]) => change(s, (db) => db.prepare(sql).run(...values));
  // The owner ticks what is there, and downloads it. What that one takes for training has 1 here.
  for (const { id } of all) old("UPDATE visitor_evenings SET looked = 1 WHERE evening = ?", id);
  change(s, (db) =>
    expect(db.prepare("SELECT evening FROM visitor_evenings WHERE looked = 1").all()).toEqual([
      { evening: all[at]!.id },
    ]),
  );
  for (const { id } of all) old("UPDATE evenings SET downloaded = version WHERE id = ?", id);
  old("UPDATE visitor_evenings SET looked = 0");
  expect(await uses()).toEqual(all.map((_, i) => (i === first ? "testing" : "not-yet")));
  expect(await choose(at, "testing")).toBe(403);
  expect(await choose(2, "testing")).toBe(204);
  // A picture that comes in there has to be looked at here too.
  old(
    "INSERT INTO pictures SELECT 'later', evening, phone, game, turn, dart, why, taken_at, size, width, height, seen, 'later' FROM pictures WHERE evening = ?",
    all[2]!.id,
  );
  expect((await uses())[2]).toBe("not-yet");
  // With the code it's the owner's phone, and stays only for testing until he says something else.
  old("UPDATE phones SET visitor = 0, barred = 0, strict = 0 WHERE id = ? AND visitor = 1", v.id);
  expect((await list(s)).phones).toMatchObject([{ id: v.id, strict: true, testOnly: true }]);
  expect((await s.owner("PATCH", `/phones/${v.id}`, { testOnly: false })).statusCode).toBe(204);
  expect((await list(s)).phones).toMatchObject([{ id: v.id, strict: false, testOnly: false }]);
  expect(await uses()).toEqual(["not-yet", "not-yet", "not-yet"]);
});

it("puts what is for testing in the script's folder for that, and takes it out again first", async () => {
  const s = await asking();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const { evenings, choose } = chosen(s);
  const v = await visitor(s);
  await v.send();
  s.clock.now += 8 * HOUR;
  await v.send();
  await v.send();
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const [a, b] = (await evenings()).map((e) => e.id) as [string, string];
  /** Where both are, and how many pictures may be used for training and for testing. */
  const now = async (going = true) => {
    await fetchEvenings({ server, code: CODE, to, going, say: () => undefined });
    const where = (id: string) =>
      ["training", "test-only", "visitors"].filter((kind) => readdirSync(join(to, kind)).some((n) => n.endsWith(id)));
    const lines = ["visitors-allowed.txt", "visitors-test.txt"].map(
      (file) => readFileSync(join(to, file), "utf8").split("\n").filter(Boolean).length,
    );
    return [where(a), where(b), ...lines];
  };
  await choose(0, "testing");
  expect(await now()).toEqual([["test-only"], ["visitors"], 0, 1]);
  await choose(1, "testing");
  expect(await now()).toEqual([["test-only"], ["test-only"], 0, 3]);
  // Not fetched again yet, because it can still get more: the copy goes aside all the same.
  await v.send();
  expect(await now(false)).toEqual([["test-only"], ["visitors"], 0, 1]);
  await choose(1, "testing");
  expect(await now()).toEqual([["test-only"], ["test-only"], 0, 4]);
  // The first one is only here any more. When its phone is for training after all, it's no test either.
  await s.owner("DELETE", `/evenings/${a}`);
  expect(await now()).toEqual([["test-only"], ["test-only"], 0, 4]);
  await choose(0, "training");
  expect(await now()).toEqual([["visitors"], ["training"], 3, 0]);

  // The other way round, for what was downloaded before the server remembered that.
  const c = (await evenings())[0]!.id;
  await s.owner("DELETE", `/evenings/${c}`);
  change(s, (db) => db.exec("UPDATE phones SET trained_at = NULL"));
  s.clock.now += 8 * HOUR;
  await v.send();
  expect((await now()).slice(1)).toEqual([["training"], 3, 0]);
  await choose(0, "testing");
  expect((await now()).slice(1)).toEqual([["visitors"], 0, 1]);
});

it("lists nothing for testing that was meant for training, also when its phone's user doesn't allow that", async () => {
  const s = await asking();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const { choose } = chosen(s);
  const v = await visitor(s);
  await v.send();
  const { token } = (await s.owner("POST", "/link")).json<{ token: string }>();
  await s.ask("POST", "/phones/link", `Link ${token}`, { key: v.key, allows: false });
  expect(await choose(0, "training")).toBe(204);
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  await fetchEvenings({ server, code: CODE, to, going: true, say: () => undefined });
  expect(readdirSync(join(to, "test-only"))).toHaveLength(1);
  for (const file of ["visitors-allowed.txt", "visitors-test.txt"])
    expect(readFileSync(join(to, file), "utf8")).toBe("");
});

it("keeps visitors apart in the script's folder, and lists what may be used of them now", async () => {
  const s = await asking();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const [own, v, w] = [await s.addPhone(), await visitor(s), await visitor(s)];
  for (const p of [v, v, w]) await p.send();
  await s.send(own.key);
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const fetchAll = async () => {
    const said: string[] = [];
    await fetchEvenings({ server, code: CODE, to, going: true, say: (line) => said.push(line) });
    return said.join("\n");
  };
  const { id } = (await list(s)).visitors!.evenings[0]!;
  const ownId = (await list(s)).evenings[0]!.id;
  const folders = () => {
    const there = (kind: string) => readdirSync(join(to, kind)).map((name) => `${kind} ${name.slice(11)}`);
    return ["training", "test-only", "visitors"].flatMap(there).sort();
  };
  const allowed = () => readFileSync(join(to, "visitors-allowed.txt"), "utf8").split("\n").filter(Boolean);
  const look = async () => {
    const { version } = (await s.owner("GET", `/evenings/${id}`)).json<{ version: number }>();
    await s.owner("PATCH", `/evenings/${id}`, { use: "training", version });
  };

  expect(await fetchAll()).toMatch(/phone A: 2 pictures, no log, from a visitor, not looked at yet/);
  expect(folders()).toEqual([`training ${ownId}`, `visitors ${id}`]);
  expect(allowed()).toEqual([]);

  await look();
  expect(await fetchAll()).toMatch(/phone A: 2 pictures, no log, from a visitor, for training/);
  expect(folders()).toEqual([`training ${ownId}`, `training ${id}`].sort());
  // As sha256sum has it, for each file that is really there. None of the owner's.
  const lines = allowed().map((line) => line.split("  ") as [string, string]);
  expect(lines).toHaveLength(3);
  for (const [sha256, file] of lines) {
    expect(
      createHash("sha256")
        .update(readFileSync(join(to, file)))
        .digest("hex"),
    ).toBe(sha256);
    expect(file).toContain(id);
  }
  const about = (evening: string) =>
    readFileSync(join(to, "training", `2026-12-23-${evening}`, "pictures.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { visitor?: true; sha256?: string });
  expect(
    about(id)
      .map((p) => [p.visitor, p.sha256])
      .sort(),
  ).toEqual(lines.map(([sha256]) => [true, sha256]));
  expect(about(ownId)[0]).not.toHaveProperty("visitor");

  // Another picture: it has to be looked at again.
  await v.send();
  await fetchAll();
  expect([folders(), allowed()]).toEqual([[`training ${ownId}`, `visitors ${id}`], []]);

  // Without a tick it's no longer allowed, also when the script can't fetch it again: it still goes on.
  await look();
  await fetchAll();
  expect(allowed()).toHaveLength(4);
  await s.owner("PATCH", `/evenings/${id}`, { use: "not-yet" });
  await fetchEvenings({ server, code: CODE, to, say: () => undefined });
  expect([folders(), allowed()]).toEqual([[`training ${ownId}`, `visitors ${id}`], []]);

  // The owner made room, and then one of them deleted everything: the copy follows that one, and stays allowed otherwise.
  await look();
  await fetchAll();
  await s.owner("DELETE", `/evenings/${id}`);
  await fetchAll();
  expect(allowed()).toHaveLength(4);
  await s.ask("DELETE", "/phone/pictures", `Bearer ${v.key}`);
  await fetchAll();
  expect(allowed()).toHaveLength(1);
  await s.ask("DELETE", "/phone/pictures", `Bearer ${w.key}`);
  await fetchAll();
  expect([folders(), allowed()]).toEqual([[`training ${ownId}`], []]);
});

it("allows nothing of a copy that still has a picture the owner deleted", async () => {
  const s = await asking();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const v = await visitor(s);
  await v.send();
  await v.send();
  const { id, version } = (await list(s)).visitors!.evenings[0]!;
  await s.owner("PATCH", `/evenings/${id}`, { use: "training", version });
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const allowed = async () => {
    await fetchEvenings({ server, code: CODE, to, going: true, say: () => undefined });
    return readFileSync(join(to, "visitors-allowed.txt"), "utf8").split("\n").filter(Boolean).length;
  };
  expect(await allowed()).toBe(2);
  // Because somebody asked, and then the rest to make room: the script only hears that one is gone, not which.
  await s.owner("DELETE", `/pictures/${String(s.rows()[0]!.id)}`);
  await s.owner("DELETE", `/evenings/${id}`);
  expect(await allowed()).toBe(0);
  expect(["training", "visitors"].map((kind) => readdirSync(join(to, kind)).length)).toEqual([0, 1]);
});

it("gives visitors room of their own", async () => {
  // Room for a large picture has to be left, before it says that there is room.
  const s = await asking({ visitors: { maxBytes: 520_000 } });
  const own = await s.addPhone();
  const v = await visitor(s);
  const large = () => fakeJpeg(1080, 1080, { scans: [[...randomBytes(300_000)].map((b) => b % 255)] });
  expect(await v.send({}, large())).toBe(201);
  expect((await joinRoom(s)).asksPictures).toEqual({ room: false });
  expect((await sayYes(s, newKey(), v.clientId)).statusCode).toBe(507);
  expect(await v.send({}, large())).toBe(507);
  expect((await s.send(own.key, {}, large())).statusCode).toBe(201);
  expect(await s.overview()).toMatchObject({ storage: "ok" });

  // The other way round too.
  const full = await asking({ maxBytes: 300_000 });
  expect((await full.send((await full.addPhone()).key, {}, large())).statusCode).toBe(507);
  expect(await (await visitor(full)).send({}, large())).toBe(201);
});

it("takes no more from a visitor, an address or all of them than they may send", async () => {
  const perDay = { phone: 3000, address: 5000, all: 8000 };
  const s = await asking({ visitors: { maxBytes: 50 * MB, perDay } });
  const own = await s.addPhone();
  const picture = () => fakeJpeg(1080, 1080, { scans: [[...randomBytes(1000)].map((b) => b % 255)] });
  const until429 = async (v: Awaited<ReturnType<typeof visitor>>, address: string) => {
    for (let n = 0; n < 20; n++) {
      const body = await s.packed(v.key, { board: around() }, picture());
      const res = await s.app.inject({ ...body, headers: { ...body.headers, "x-forwarded-for": address } });
      if (res.statusCode === 429) return n;
      expect(res.statusCode).toBe(201);
    }
    return Infinity;
  };
  const [a, b, c, d] = [await visitor(s), await visitor(s), await visitor(s), await visitor(s)];
  // A picture is a little more than 1,000 bytes.
  expect(await until429(a, "1.1.1.1")).toBe(3);
  expect(await until429(b, "1.1.1.1")).toBe(2);
  expect(await until429(c, "2.2.2.2")).toBe(3);
  expect(await until429(d, "3.3.3.3")).toBe(0);
  s.clock.now += 24 * HOUR;
  // One home has many networks with IPv6.
  expect(await until429(a, "2001:db8:1:1::1")).toBe(3);
  expect(await until429(b, "2001:db8:1:2::1")).toBe(2);
  expect(await until429(c, "2001:db8:2:1::1")).toBe(3);
  expect((await s.send(own.key)).statusCode).toBe(201);
  s.clock.now += 24 * HOUR;
  await s.app.inject({ url: "/healthz" });
  expect(await d.send()).toBe(201);
});

it("lets only so many new phones in, and a phone in only so many rooms", async () => {
  const s = await asking();
  const { clientId } = await joinRoom(s);
  const from = async (address: string, key = newKey()) => (await sayYes(s, key, clientId, { address })).statusCode;
  const known = newKey();
  expect(await from("1.1.1.1", known)).toBe(201);
  for (let n = 1; n < 5; n++) expect(await from("1.1.1.1")).toBe(201);
  expect(await from("1.1.1.1")).toBe(429);
  expect(await from("1.1.1.1", known)).toBe(201);
  expect(await from("2.2.2.2")).toBe(201);
  for (const n of [1, 2, 3, 4, 5]) {
    s.store.createRoom(`MORE2${n}`);
    const at = await joinRoom(s, "camera", `MORE2${n}`);
    const res = await sayYes(s, known, at.clientId, { room: `MORE2${n}`, address: "4.4.4.4" });
    expect(res.statusCode, `room ${n}`).toBe(n === 5 ? 429 : 201);
  }
});

it("answers a visitor's phone only so often, and lets it delete all the same", async () => {
  const s = await asking();
  const [v, other] = [await visitor(s), await visitor(s)];
  const ask = async (method: "GET" | "DELETE" | "PATCH", path: string, key = v.key) =>
    (await s.ask(method, path, `Bearer ${key}`)).statusCode;
  await v.send();
  let n = 0;
  while ((await ask("GET", "/phone")) === 200) expect(n++).toBeLessThan(100);
  for (const [method, path] of [
    ["GET", "/phone/left"],
    ["PATCH", "/phone"],
  ] as const)
    expect(await ask(method, path), path).toBe(429);
  // Not another phone at the same address, and not the owner's.
  expect(await ask("GET", "/phone", other.key)).toBe(200);
  const own = await s.addPhone();
  for (let i = 0; i < 100; i++) await ask("GET", "/phone", own.key);
  expect(await ask("GET", "/phone", own.key)).toBe(200);
  expect(await ask("DELETE", "/phone/pictures")).toBe(200);
  expect(s.files()).toEqual([]);
  n = 0;
  while ((await ask("DELETE", "/phone/pictures")) === 200) expect(n++).toBeLessThan(100);
  s.clock.now += 60_000;
  expect(await ask("DELETE", "/phone/pictures")).toBe(200);
  expect(await ask("GET", "/phone")).toBe(200);
});

it("knows how much there is without adding it up each time", async () => {
  const s = await asking();
  const [own, v] = [await s.addPhone(), await visitor(s)];
  const added = async () => {
    const { used, visitors } = await list(s);
    return [used, visitors!.used];
  };
  await s.send(own.key);
  await v.send();
  const before = await added();
  await s.send(own.key);
  await v.send();
  await v.send();
  const after = await added();
  // Blocks of 4 KB on the disk. The owner's part has the database too, that can grow.
  expect(after[1]! - before[1]!).toBe(2 * 4096);
  expect(after[0]! - before[0]!).toBeGreaterThanOrEqual(4096);
  // The same as after adding all of it up again.
  await s.stop();
  const again = await asking({ dir: s.base });
  expect((await list(again)).visitors!.used).toBe(after[1]);
  await again.ask("DELETE", "/phone/pictures", `Bearer ${v.key}`);
  expect((await list(again)).visitors!.used).toBe(0);
});

it("never deletes what the owner's phones sent, also when an older version ran in between", async () => {
  const s = await asking();
  const [own, v, w] = [await s.addPhone(), await visitor(s), await visitor(s)];
  await v.send();
  await w.send();
  const theirs = (await list(s)).visitors!.evenings[0]!.id;
  // How an older version looks for the evening of a room.
  change(s, (db) => expect(db.prepare("SELECT id FROM evenings WHERE room = 'ROOM22'").all()).toEqual([]));
  await s.send(own.key);
  const ours = (await list(s)).evenings[0]!.id;
  await s.stop();
  // It puts visitors' pictures with the owner's. And as if it had also been the other way round.
  change(s, (db) => {
    db.prepare("UPDATE pictures SET evening = ? WHERE phone = ?").run(ours, w.id);
    db.prepare("UPDATE pictures SET evening = ? WHERE phone = ?").run(theirs, own.id);
    db.prepare("DELETE FROM visitor_parts WHERE phone = ?").run(w.id);
  });
  const after = await asking({ dir: s.base, now: START + YEAR + HOUR });
  await expect.poll(() => after.files().length).toBe(1);
  expect(after.rows().map((r) => r.phone)).toEqual([own.id]);
});

it("deletes after a year what a phone sent as a visitor, and not what it sent once it was the owner's", async () => {
  const s = await asking();
  const v = await visitor(s);
  await v.send();
  expect((await s.owner("POST", "/phones", { key: v.key })).statusCode).toBe(201);
  await s.send(v.key);
  expect(await list(s)).toMatchObject({
    evenings: [{ pictures: 1, testPhones: [] }],
    visitors: { evenings: [{ pictures: 1 }] },
  });
  await s.stop();
  const after = await start({ dir: s.base, now: START + YEAR + HOUR });
  await expect.poll(() => after.files().length).toBe(1);
  expect(await list(after)).toMatchObject({ evenings: [{ pictures: 1 }] });
  expect(await list(after)).not.toHaveProperty("visitors");
});

it("forgets a visitor's phone that sent nothing for a year", async () => {
  const s = await asking();
  await visitor(s);
  await s.stop();
  const later = await asking({ dir: s.base, now: START + YEAR - HOUR });
  expect((await list(later)).visitors!.phones).toHaveLength(1);
  await later.stop();
  const after = await asking({ dir: s.base, now: START + YEAR + HOUR });
  expect((await list(after)).visitors!.phones).toEqual([]);
});

it("lets a phone that stopped begin again, but not one that the owner turned off", async () => {
  const s = await asking();
  const v = await visitor(s);
  await v.send();
  await s.ask("DELETE", "/phone", `Bearer ${v.key}`);
  expect(await v.send()).toBe(401);
  expect((await sayYes(s, v.key, v.clientId)).json()).toMatchObject({ id: v.id });
  expect(await v.send()).toBe(201);

  await s.owner("DELETE", `/phones/${v.id}`);
  expect((await sayYes(s, v.key, v.clientId)).statusCode).toBe(403);
  // It can still delete what it sent, and that doesn't let it in again.
  expect((await s.ask("DELETE", "/phone/pictures", `Bearer ${v.key}`)).statusCode).toBe(200);
  expect((await sayYes(s, v.key, v.clientId)).statusCode).toBe(403);
  expect(s.files()).toEqual([]);
});

it("keeps visitors when the code changes, and takes nothing from them once the server doesn't ask", async () => {
  const s = await asking();
  const v = await visitor(s);
  await v.send();
  await s.stop();
  const other = await asking({ dir: s.base, code: "another-Long-Code-0815" });
  const phone = async (at: Server) => (await at.ask("GET", "/phone", `Bearer ${v.key}`)).json<object>();
  expect(await phone(other)).toMatchObject({ visitor: true, pictures: 1, storage: "ok" });
  await other.stop();
  const off = await start({ dir: s.base });
  expect((await off.send(v.key, { board: around() })).statusCode).toBe(403);
  expect((await list(off)).visitors!.evenings).toHaveLength(1);
  expect((await off.ask("DELETE", "/phone/pictures", `Bearer ${v.key}`)).json()).toMatchObject({ deleted: 1 });
  expect(off.files()).toEqual([]);
});

it("deletes what visitors sent after a year, also from copies of what isn't here any more", async () => {
  const s = await asking();
  const [own, v] = [await s.addPhone(), await visitor(s)];
  const [here, gone] = [await visitor(s), await visitor(s, { room: "OTHER2" })];
  await s.send(own.key);
  await v.send();
  await here.send();
  await gone.send({ room: "OTHER2", game: "g_other" });
  const { evenings } = (await list(s)).visitors!;
  for (const { id } of evenings) await s.owner("GET", `/evenings/${id}/file`);
  const there = evenings.find((e) => e.phones[0] === gone.id)!;
  // To make room: that says nothing about copies.
  await s.owner("DELETE", `/evenings/${there.id}`);
  type Gone = { id: string; copies: boolean; takenBack: { phone: number }[] };
  const goneNow = async (at: Server) => (await at.owner("GET", "/")).json<{ gone: Gone[] }>().gone;
  expect(await goneNow(s)).toMatchObject([{ id: there.id, copies: false, takenBack: [] }]);
  await s.stop();

  const before = await start({ dir: s.base, now: START + YEAR - HOUR });
  expect((await list(before)).visitors!.evenings).toMatchObject([{ pictures: 2 }]);
  await before.stop();
  // Also when the server doesn't ask any more.
  const after = await start({ dir: s.base, now: START + YEAR + HOUR });
  await expect.poll(async () => (await goneNow(after)).length).toBe(2);
  const taken = (await goneNow(after)).map((g) => [g.id, g.takenBack.map((t) => t.phone)]);
  expect(new Map(taken as [string, number[]][])).toEqual(
    new Map([
      [there.id, [gone.id]],
      [evenings.find((e) => e !== there)!.id, [v.id, here.id]],
    ]),
  );
  expect(await list(after)).toMatchObject({ evenings: [{ pictures: 1, phones: [own.id] }] });
  expect(after.files()).toHaveLength(1);
});

it("gives a phone its key back from a cookie, that is good for nothing else", async () => {
  const s = await asking();
  const { clientId } = await joinRoom(s);
  const key = newKey();
  const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]);
  const given = cookieOf(await sayYes(s, key, clientId));
  expect(given).toBe(
    `knurl-phone=${key}; Max-Age=${YEAR / 1000}; Path=/api/training; HttpOnly; Secure; SameSite=Strict`,
  );
  // As long as the last picture, not as long as the yes.
  const sent = await s.send(key, { board: around(), age: 5 * HOUR });
  expect(cookieOf(sent)).toContain(`Max-Age=${(YEAR - 5 * HOUR) / 1000};`);
  const link = await s.addPhoneByLink();
  expect(cookieOf(await s.send(link.key))).toContain(link.key);
  expect((await s.send((await s.addPhone()).key)).headers).not.toHaveProperty("set-cookie");

  const cookie = `other=1; knurl-phone=${key}`;
  const again = (headers: Record<string, string>) =>
    s.app.inject({ method: "POST", url: "/api/training/phone/again", headers });
  const page = { "sec-fetch-site": "same-origin" };
  const phone = { key, on: true, visitor: true, link: false, barred: false };
  expect((await again({ ...page, cookie })).json()).toMatchObject({ asks: true, phone });
  expect((await again(page)).json()).toEqual({ asks: true });
  const old = { host: "knurl.example", origin: "https://knurl.example" };
  expect((await again({ ...old, cookie })).json()).toMatchObject({ phone: { key } });
  // Another site, another part of the same domain, and one that doesn't say who it is.
  for (const from of [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site", origin: "https://other.example" },
    { ...old, origin: "https://other.example" },
    { host: "knurl.example" },
  ] as Record<string, string>[]) {
    const res = await again({ ...from, cookie });
    expect([res.statusCode, res.body.includes(key)], JSON.stringify(from)).toEqual([403, false]);
  }
  for (const [method, url] of [
    ["GET", "/phone"],
    ["GET", "/phone/left"],
    ["GET", "/"],
    ["DELETE", "/phone"],
    ["DELETE", "/phone/pictures"],
    ["DELETE", "/pictures"],
    ["POST", "/pictures"],
  ] as const) {
    const res = await s.app.inject({ method, url: `/api/training${url}`, headers: { ...page, cookie } });
    expect(res.statusCode, `${method} ${url}`).toBe(401);
  }
  // Also after it stopped: that is when it's for.
  await s.ask("DELETE", "/phone", `Bearer ${key}`);
  expect((await again({ ...page, cookie })).json()).toMatchObject({ phone: { key, on: false } });
  const deleted = await s.ask("DELETE", "/phone/pictures", `Bearer ${key}`);
  expect(cookieOf(deleted)).toMatch(/^knurl-phone=; Max-Age=0;/);
  const nothing = await again({ ...page, cookie });
  expect([nothing.json(), cookieOf(nothing)]).toEqual([{ asks: true }, expect.stringContaining("Max-Age=0")]);
});

it("keeps no key and no room of a visitor that somebody could read", async () => {
  const s = await asking();
  const v = await visitor(s);
  await v.send();
  s.clock.now += 49 * HOUR;
  await s.stop();
  await (await asking({ dir: s.base, now: s.clock.now })).stop();
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  const all = ["phones", "visited", "visitor_evenings", "visitor_parts", "evenings"].map((t) =>
    db.prepare(`SELECT * FROM ${t}`).all(),
  );
  db.close();
  expect(JSON.stringify(all)).not.toMatch(new RegExp(`${v.key}|ROOM22`));
  expect(all[1]).toEqual([]);
});
