import { packBoardPicture } from "@knurl/protocol/board-session";
import { TRAINING_CONTENT_TYPE, type Told } from "@knurl/protocol/training";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { fakeJpeg } from "./fake-jpeg";
import { fetchEvenings } from "./fetch-evenings";
import { cleanup, CODE, HOUR, START, start, unzip } from "./test-server";

/** What somebody said yes to, and so which AI services may see it. An old yes may never look like a new one. */
type Server = Awaited<ReturnType<typeof start>>;
const AI = "One and Another";
const NEW: Told = { text: 2, ai: AI };
const OLD: Told = { text: 1, ai: null };
const serve = (options: Parameters<typeof start>[0] = {}) =>
  start({ visitors: { maxBytes: 50e6 }, ai: AI, ...options });
const newKey = () => randomBytes(32).toString("base64url");
const around = (side: number) =>
  [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ].map(([x, y]) => ({ x: side / 2 + 0.3 * side * x!, y: side / 2 + 0.3 * side * y!, confidence: 0.9 }));
const LINES = [{ t: START, type: "frame", ms: 90, board: true, tips: [] }];

async function cameraIn(s: Server): Promise<string> {
  const ws = await s.app.injectWS("/ws");
  cleanup.push(() => ws.terminate());
  return new Promise((done) => {
    ws.on("message", (data: Buffer) => {
      const m = JSON.parse(data.toString()) as { type: string; clientId: string; asksPictures?: object };
      if (m.type !== "welcome") return;
      expect(m.asksPictures).toEqual({ room: true, ai: AI });
      done(m.clientId);
    });
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room: "ROOM22", role: "camera" }));
  });
}
/** Each from another home: only so many new ones come from one in a day. */
let homes = 0;
/** Somebody says yes on the camera page, or its phone comes into the room again. */
async function visitor(s: Server, told?: unknown, key = newKey()) {
  const clientId = await cameraIn(s);
  const address = `${++homes}.1.1.1`;
  const yes = async (told?: unknown) =>
    (await s.ask("POST", "/phones/visitor", undefined, { key, room: "ROOM22", clientId, told }, address)).statusCode;
  expect(await yes(told)).toBe(201);
  /** `made`: what its yes was to when the picture was made. */
  const send = async (made = NEW) =>
    expect((await s.send(key, { board: around(1080) }, undefined, undefined, made)).statusCode).toBe(201);
  const log = async (t = 0, made = NEW) =>
    expect((await s.sendLog(key, [{ ...LINES[0]!, t: START + t }], {}, made)).statusCode).toBe(201);
  return { key, yes, send, log };
}
async function session(s: Server, told?: unknown, key = newKey()) {
  let link = (await s.owner("GET", "/")).json<{ dartsLink: { token: string } | null }>().dartsLink;
  link ??= (await s.owner("POST", "/darts-link", { sessions: 30, until: s.clock.now + 50 * HOUR })).json();
  const id = randomBytes(6).toString("hex");
  const begin = (told?: unknown) =>
    s.ask("POST", "/sessions", `Link ${link!.token}`, { key, session: id, before: false, told });
  const { deletes } = (await begin(told)).json<{ deletes: number }>();
  const send = async (place: string) => {
    const info = { session: id, place, age: 0, deletes, board: around(1600), tips: [], app: "abc1234" };
    const more = { from: { width: 2160, height: 3840 }, model: "knurl-darts-0.5.0.onnx" };
    const jpeg = fakeJpeg(1600, 1600, { scans: [[...randomBytes(9)].map((b) => b % 250)] });
    const res = await s.app.inject({
      ...{ method: "POST", url: "/api/training/sessions/pictures" },
      headers: { authorization: `Bearer ${key}`, "content-type": TRAINING_CONTENT_TYPE },
      payload: Buffer.from(packBoardPicture({ ...info, ...more }, jpeg)),
    });
    expect(res.statusCode).toBe(201);
  };
  return { id, key, begin, send };
}
interface Line {
  ai: string;
  yes?: Told;
  place?: string;
  why?: string;
}
/** What the download says of each picture and log, in the order of the files. */
async function lines(s: Server, whose = ""): Promise<Line[]> {
  const { url } = (await s.owner("POST", `/download${whose}`)).json<{ url: string }>();
  return [...unzip((await s.app.inject({ url })).rawPayload)]
    .filter(([name]) => /(pictures|logs)\.jsonl$/.test(name))
    .flatMap(([, data]) => data.toString().trim().split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
}
const visitors = (s: Server) => lines(s, "?whose=visitors");
const listed = async (s: Server) => {
  type Evening = { id: string; version: number; told?: object };
  const all = (await s.owner("GET", "/")).json<{ evenings: Evening[]; visitors: { evenings: Evening[] } }>();
  return { own: all.evenings, visitors: all.visitors.evenings };
};

it("tells every page whom the owner named, without asking who wants to know", async () => {
  const s = await serve();
  expect((await s.ask("GET", "/who-sees")).json()).toEqual({ ai: AI });
  const none = await start();
  expect((await none.ask("GET", "/who-sees")).json()).toEqual({ ai: null });
});

it("takes a yes that says nothing, or something strange, for one to the old text", async () => {
  const s = await serve();
  for (const told of [undefined, null, "2", { text: 2 }, { text: 1, ai: AI }, { ...NEW, ai: "" }, { ...NEW, more: 1 }])
    await (await visitor(s, told)).send();
  expect((await visitors(s)).map((l) => l.yes)).toEqual(Array.from({ length: 7 }, () => OLD));
});

it("keeps what kind of phone it is only of the owner's own, and after a yes that named it", async () => {
  const s = await serve();
  const own = await s.addPhone();
  const NAMES: Told = { text: 3, ai: AI };
  const [a, b, c] = [await visitor(s, NAMES), await visitor(s, NEW), await visitor(s, NAMES)];
  // Each at another moment: the same log twice is kept once.
  let t = START;
  const log = (model: string) => [
    { ...LINES[0]!, t: ++t },
    { t, type: "device", system: "Android", model },
  ];
  const send = async (key: string, model: string, told?: Told) =>
    expect((await s.sendLog(key, log(model), {}, told)).statusCode).toBe(201);
  await send(own.key, "Own 1");
  await send(a.key, "Named 2", NAMES);
  // Its yes was to the text from before that, whatever a page says now.
  await send(b.key, "Old 3", NEW);
  await send(b.key, "Old 4", NAMES);
  // What was made before this yes, and waited.
  await send(c.key, "Old 5", NEW);
  const link = (await s.owner("POST", "/link")).json<{ token: string }>();
  const linked = newKey();
  await s.ask("POST", "/phones/link", `Link ${link.token}`, { key: linked, allows: true, told: NAMES });
  await send(linked, "Linked 6", NAMES);
  const all = async (whose: string) => {
    const { url } = (await s.owner("POST", `/download${whose}`)).json<{ url: string }>();
    const files = [...unzip((await s.app.inject({ url })).rawPayload)].filter(([name]) => /log-game/.test(name));
    return files.map(([, data]) => data.toString()).join("");
  };
  const text = (await all("")) + (await all("?whose=visitors"));
  expect(text.match(/"model":"[^"]+"/g)!.sort()).toEqual(
    ["Linked 6", "Named 2", "Own 1"].map((model) => `"model":"${model}"`),
  );
  // The rest of those logs is there.
  expect(text.match(/"type":"frame"/g)).toHaveLength(6);
});

it("keeps with each picture what the yes was to when it came in", async () => {
  const s = await serve();
  // A page that was still open showed the old text, and the phone goes on with that.
  const a = await visitor(s);
  await a.send();
  // Once more, by a page that shows the new one: it's no new yes, so it stays what it was.
  expect(await a.yes(NEW)).toBe(201);
  await a.send();
  expect((await visitors(s)).map((l) => l.yes)).toEqual([OLD, OLD]);
  // Its user stops, and says yes to the new text.
  await s.ask("DELETE", "/phone", `Bearer ${a.key}`);
  expect(await a.yes(NEW)).toBe(201);
  await a.send();
  await a.log();
  expect((await visitors(s)).map((l) => l.yes)).toEqual([OLD, OLD, NEW, NEW]);
  // In the next room it says the same again. A page that names others, or nobody, takes that away from what comes next.
  expect(await a.yes(NEW)).toBe(201);
  await a.send();
  expect(await a.yes({ ...NEW, ai: "Somebody Else" })).toBe(201);
  await a.send();
  expect(await a.yes(NEW)).toBe(201);
  await a.send();
  expect((await visitors(s)).map((l) => l.yes)).toEqual([OLD, OLD, NEW, NEW, OLD, OLD, NEW]);
  // The log has parts of both by now: the strictest counts.
  await a.log(1000);
  expect((await visitors(s)).at(-1)).toMatchObject({ yes: OLD, ai: "no" });
});

it("takes what waited on the phone for what it was when it was made", async () => {
  const s = await serve();
  const a = await visitor(s, NEW);
  for (const made of [OLD, { ...NEW, ai: "Somebody Else" }, NEW]) {
    await a.send(made);
    await a.log(made === NEW ? 2 : made === OLD ? 0 : 1, made);
  }
  expect((await visitors(s)).map((l) => l.yes)).toEqual([OLD, OLD, NEW, OLD]);
  // A phone can say anything about its picture. Without a yes to that it counts for nothing.
  const b = await visitor(s);
  await b.send(NEW);
  expect((await visitors(s)).filter((l) => l.yes!.text === 2)).toHaveLength(1);
});

it("never makes an old yes a new one by giving a phone its key back", async () => {
  const s = await serve();
  const a = await visitor(s);
  const res = await s.app.inject({
    ...{ method: "POST", url: "/api/training/phone/again" },
    headers: { cookie: `knurl-phone=${a.key}`, "sec-fetch-site": "same-origin" },
  });
  expect(res.json()).toMatchObject({ phone: { key: a.key, on: true } });
  expect(res.json<{ phone: object }>().phone).not.toHaveProperty("told");
  await a.send();
  expect(await a.yes(NEW)).toBe(201);
  await a.send();
  expect((await visitors(s)).map((l) => l.yes)).toEqual([OLD, OLD]);
});

it("says the same of a phone that was turned on with a link, and asks the owner about his own", async () => {
  const s = await serve();
  const turnOn = async (told?: Told, again = false) => {
    const { token } = (await s.owner("POST", "/link")).json<{ token: string }>();
    const key = newKey();
    const yes = (told?: Told) => s.ask("POST", "/phones/link", `Link ${token}`, { key, allows: true, told });
    expect((await yes(told)).statusCode).toBe(201);
    if (again) await yes(NEW);
    await s.send(key, {}, undefined, undefined, NEW);
  };
  await turnOn(NEW);
  await turnOn(undefined, true);
  await s.send((await s.addPhone()).key);
  expect((await lines(s)).map((l) => [l.ai, l.yes])).toEqual([
    ["yes", NEW],
    ["no", OLD],
    ["ask", undefined],
  ]);
  expect((await listed(s)).own[0]!.told).toEqual({ ai: [AI], all: false, own: true });
});

it("counts a yes to a session only for that session", async () => {
  const s = await serve();
  const a = await visitor(s);
  const b = await session(s, NEW, a.key);
  await a.send();
  for (const place of ["photo-1", "turn-1-0", "turn-1-1"]) await b.send(place);
  const said = async () => (await visitors(s)).map((l) => [l.place ?? "a game", l.yes]);
  expect((await said()).sort()).toEqual([
    ["a game", OLD],
    ["photo-1", NEW],
    ["turn-1-0", NEW],
    ["turn-1-1", NEW],
  ]);
  // The answer got lost and it asks again, with a page that shows another text by now.
  await b.begin({ ...NEW, ai: "Somebody Else" });
  await b.send("turn-2-1");
  expect((await said()).find(([place]) => place === "turn-2-1")).toEqual(["turn-2-1", OLD]);
  // A phone that was only on for a session says its first yes to games.
  const c = await session(s, undefined);
  const games = await visitor(s, NEW, c.key);
  await games.send();
  expect((await visitors(s)).filter((l) => !l.place).map((l) => l.yes)).toContainEqual(NEW);
});

it("opens nothing for an AI service before the owner chose what it's for, also in the copy of the script", async () => {
  const s = await serve();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const a = await session(s, NEW);
  await a.send("turn-1-1");
  const of = async () => (await listed(s)).visitors[0]!;
  expect((await of()).told).toEqual({ ai: [AI], all: true, own: false });
  expect((await visitors(s)).map((l) => l.ai)).toEqual(["not-yet"]);
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const summary = async () => {
    await fetchEvenings({ server, code: CODE, to, going: true, say: () => undefined });
    return readFileSync(join(to, "summary.txt"), "utf8");
  };
  expect(await summary()).toContain("not looked at yet, not for an AI service yet");
  await s.owner("PATCH", `/evenings/${a.id}`, { use: "testing", version: (await of()).version });
  expect((await visitors(s)).map((l) => l.ai)).toEqual(["yes"]);
  expect(await summary()).toContain("only for testing, may be seen by an AI service");
});

it("takes all that was there before for a yes to the old text, and changes nothing else", async () => {
  const s = await serve();
  const [own, friend] = [await s.addPhone(), await s.addPhoneByLink(true)];
  for (const [i, { key }] of [own, friend].entries()) {
    await s.send(key);
    await s.sendLog(key, [{ ...LINES[0]!, t: START + i }]);
  }
  const a = await visitor(s, NEW);
  await a.send();
  const b = await session(s, NEW, a.key);
  await b.send("photo-1");
  const files = s.files();
  await s.stop();
  const change = (sql: string) => {
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    db.exec(sql);
    db.close();
  };
  // As it was in the version before.
  change(
    `DROP TRIGGER let_in; DROP TRIGGER told_picture; DROP TRIGGER told_log; DROP TABLE told;
     ALTER TABLE phones DROP COLUMN yes_text; ALTER TABLE phones DROP COLUMN yes_ai;
     ALTER TABLE board_sessions DROP COLUMN yes_text; ALTER TABLE board_sessions DROP COLUMN yes_ai; PRAGMA user_version = 11;`,
  );
  const after = await serve({ dir: s.base });
  expect(after.files()).toEqual(files);
  expect((await visitors(after)).map((l) => [l.ai, l.yes])).toEqual([
    ["no", OLD],
    ["no", OLD],
  ]);
  expect((await lines(after)).map((l) => l.ai).sort()).toEqual(["ask", "ask", "no", "no"]);
  // What is on goes on, under the text that it said yes to.
  expect((await after.send(a.key, { board: around(1080) })).statusCode).toBe(201);
  expect((await after.send(friend.key)).statusCode).toBe(201);
  expect((await visitors(after)).map((l) => l.yes)).toEqual([OLD, OLD, OLD]);
  expect((await lines(after)).filter((l) => l.ai === "yes")).toEqual([]);
});

it("forgets what the yes was to together with the picture", async () => {
  const s = await serve();
  const a = await visitor(s, NEW);
  await a.send();
  await a.log();
  const told = () => {
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM told").get() as { n: number };
    db.close();
    return n;
  };
  expect(told()).toBe(2);
  await s.ask("DELETE", "/phone/pictures", `Bearer ${a.key}`);
  expect(told()).toBe(0);
});
