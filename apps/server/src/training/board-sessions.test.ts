import { packBoardPicture, type BoardMarks, type BoardPicture } from "@knurl/protocol/board-session";
import { TRAINING_CONTENT_TYPE } from "@knurl/protocol/training";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { fakeJpeg } from "./fake-jpeg";
import { fetchEvenings } from "./fetch-evenings";
import { cleanup, CODE, HOUR, START, start, unzip } from "./test-server";

type Server = Awaited<ReturnType<typeof start>>;
const DAY = 24 * HOUR;
const newKey = () => randomBytes(32).toString("base64url");
const newId = () => randomBytes(6).toString("hex");
/** Visitors aren't asked on this server: a link is enough. */
const serve = (options: Parameters<typeof start>[0] = {}) =>
  start({ visitors: { maxBytes: 50e6, asks: false }, ...options });
/** The double ring is 60% of the picture. */
const around = (side: number, part = 0.6) =>
  [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ].map(([x, y]) => ({ x: side / 2 + (x! * part * side) / 2, y: side / 2 + (y! * part * side) / 2, confidence: 0.9 }));

interface Overview {
  dartsLink: (Record<"most" | "used" | "complete" | "busy" | "nothing", number> & { token: string }) | null;
  dartsRoom: number;
  visitors: { evenings: { id: string; use: string; pictures: number; version: number; session: object }[] };
}
const overview = async (s: Server) => (await s.owner("GET", "/")).json<Overview>();
const makeLink = async (s: Server, sessions = 30, until = s.clock.now + 14 * DAY) => {
  const res = await s.owner("POST", "/darts-link", { sessions, until });
  return { status: res.statusCode, ...res.json<{ token: string }>() };
};

/** Somebody who said yes. `key`: of a phone that was here before. */
async function person(
  s: Server,
  token: string,
  { key = newKey(), session = newId(), before = false, address = "", text = 1, ai = null as string | null } = {},
) {
  const told = text > 1 ? { told: { text, ai } } : {};
  const res = await s.ask("POST", "/sessions", `Link ${token}`, { key, session, before, ...told }, address);
  const { deletes } = res.json<{ deletes: number }>();
  const auth = `Bearer ${key}`;
  let nth = 0;
  const packed = (place: string, info: Partial<BoardPicture> = {}, jpeg?: Uint8Array) => {
    const side = 1600;
    const all = {
      session,
      place,
      age: 0,
      deletes,
      board: around(side),
      tips: [],
      from: { width: 2160, height: 3840 },
      model: "knurl-darts-0.5.0.onnx",
      app: "abc1234",
    };
    return Buffer.from(
      packBoardPicture(
        { ...all, ...info },
        jpeg ?? fakeJpeg(side, side, { scans: [[...randomBytes(8)].map((b) => b % 250), [++nth]] }),
      ),
    );
  };
  return {
    ...{ status: res.statusCode, key, session, auth, packed },
    send: async (...a: Parameters<typeof packed>) =>
      (
        await s.app.inject({
          method: "POST",
          url: "/api/training/sessions/pictures",
          headers: {
            authorization: auth,
            "content-type": TRAINING_CONTENT_TYPE,
            ...(address && { "x-forwarded-for": address }),
          },
          payload: packed(...a),
        })
      ).statusCode,
    mark: async (turn: number, place: string, more: Partial<BoardMarks> = {}) =>
      (await s.ask("POST", "/sessions/marks", auth, { session, turn, place, darts: [], ...more })).statusCode,
    sent: async () =>
      (await s.ask("GET", "/sessions", auth)).json<{
        sessions: {
          id: string;
          until: number | null;
          takes: number | null;
          places: string[];
          turns: number[];
          ai: string | null;
        }[];
      }>().sessions,
  };
}

it("lets somebody begin only with the owner's link, for so many sessions and until he stops it", async () => {
  const s = await serve();
  expect((await overview(s)).dartsLink).toBeNull();
  expect((await person(s, "no-such-link")).status).toBe(410);
  for (const body of [
    {},
    { sessions: 0 },
    { sessions: 5, until: s.clock.now - 1 },
    { sessions: 5, until: s.clock.now + 200 * DAY },
  ])
    expect((await s.owner("POST", "/darts-link", body)).statusCode).toBe(400);
  expect((await s.ask("POST", "/darts-link", "Code wrong", {})).statusCode).toBe(401);
  const { token } = await makeLink(s, 2);
  expect((await makeLink(s)).status).toBe(409);
  // He can show it again, for as long as it works.
  expect((await overview(s)).dartsLink).toMatchObject({ token, most: 2, used: 0 });
  // Some apps open a link by themselves.
  const open = async () => (await s.ask("GET", "/sessions/open", `Link ${token}`)).statusCode;
  expect([await open(), await open()]).toEqual([204, 204]);
  // Never in an address: a server around this one can keep those.
  expect((await s.ask("GET", `/sessions/open?link=${token}`, "")).statusCode).toBe(401);

  const a = await person(s, token);
  expect(a.status).toBe(201);
  // The answer got lost: the same session, and it counts once.
  expect((await person(s, token, a)).status).toBe(201);
  // Somebody else's.
  expect((await person(s, token, { session: a.session })).status).toBe(409);
  const b = await person(s, token);
  expect((await overview(s)).dartsLink).toMatchObject({ used: 2 });
  expect([await open(), (await person(s, token)).status]).toEqual([410, 410]);
  // Who is busy goes on, until he stops it.
  expect(await a.send("photo-1")).toBe(201);
  expect((await s.owner("DELETE", "/darts-link")).statusCode).toBe(204);
  expect([await a.send("photo-2"), await b.send("photo-1")]).toEqual([410, 410]);
  // What was sent can still be seen and deleted.
  expect(await a.sent()).toMatchObject([{ id: a.session, until: null, places: ["photo-1"] }]);
  const gone = await s.ask("POST", "/sessions/delete", a.auth, { session: a.session });
  expect([gone.json(), String(gone.headers["set-cookie"])]).toEqual([
    { deleted: 1 },
    expect.stringContaining("Max-Age=0"),
  ]);
  expect([s.files(), await a.sent()]).toEqual([[], []]);
  expect((await makeLink(s)).status).toBe(201);
});

it("takes only a square around a board for a place of the session, and another one in its place", async () => {
  const s = await serve();
  const a = await person(s, (await makeLink(s)).token);
  const jpeg = (width: number, height = width) => fakeJpeg(width, height, { scans: [[width % 250]] });
  expect(await a.send("photo-1", { board: around(3200) }, jpeg(3200))).toBe(201);
  for (const [what, place, info, file] of [
    ["too large", "photo-2", {}, jpeg(3201)],
    ["not square", "photo-2", {}, jpeg(1600, 1200)],
    ["the whole room", "photo-2", { board: around(1600, 0.2) }, undefined],
    ["a turn without a board", "turn-1-1", { board: null }, undefined],
    ["another place", "turn-21-1", {}, undefined],
    ["a sixth picture", "turn-1-6", {}, undefined],
    ["a place from before there was one for each turn", "before", {}, undefined],
    ["a name", "photo-2", { name: "Ann" }, undefined],
  ] as const)
    expect(await a.send(place, info as Partial<BoardPicture>, file), what).toBe(400);
  // A person put the square around a board that the model doesn't find.
  expect(await a.send("photo-2", { board: null })).toBe(201);
  expect(await a.send("photo-2")).toBe(201);
  expect(s.files()).toHaveLength(2);
  expect(s.rows().map((r) => r.why)).toEqual(["empty", "empty"]);
  expect((await a.sent())[0]!.places).toEqual(["photo-1", "photo-2"]);
  // Somebody else can't send to it, or delete it.
  const other = await person(s, (await overview(s)).dartsLink!.token);
  expect((await s.ask("POST", "/sessions/delete", other.auth, { session: a.session })).statusCode).toBe(404);
  const wrong = await s.app.inject({
    ...{ method: "POST", url: "/api/training/sessions/pictures", payload: a.packed("photo-3") },
    headers: { authorization: other.auth, "content-type": TRAINING_CONTENT_TYPE },
  });
  expect(wrong.statusCode).toBe(410);
});

it("takes pictures of two hours, for two days more", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const a = await person(s, token);
  for (const place of ["turn-1-0", "turn-1-1", "turn-1-3", "turn-2-1"]) expect(await a.send(place)).toBe(201);
  // Nobody knows whether somebody is done, as long as more can come.
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 0, busy: 1 });
  s.clock.now += 3 * HOUR;
  // Made in time, and sent later.
  expect(await a.send("turn-3-1", { age: 2 * HOUR })).toBe(201);
  expect(await a.send("turn-4-1")).toBe(410);
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 1, busy: 0 });
  // Only in a picture of that turn, that is there.
  expect([await a.mark(1, "turn-2-1"), await a.mark(1, "turn-1-5")]).toEqual([410, 410]);
  const first = { why: "first", mark: { is: "seen", x: 812.5, y: 700 } } as const;
  const darts: BoardMarks["darts"] = [
    {
      marks: [first, { why: "apart", mark: { is: "hidden", x: 815, y: 701.5 } }],
      score: { segment: "D16", right: true },
    },
    { marks: [{ why: "count", mark: { is: "unseen" } }] },
    { marks: [first, { why: "apart", mark: null }] },
  ];
  expect(await a.mark(1, "turn-1-3", { darts, out: 1, more: true })).toBe(204);
  s.clock.now += 46 * HOUR;
  for (const turn of [2, 3]) expect(await a.mark(turn, `turn-${turn}-1`)).toBe(204);
  const times = { session: a.session, throwing: 412, marking: 290 };
  expect((await s.ask("POST", "/sessions/times", a.auth, times)).statusCode).toBe(204);
  s.clock.now += 2 * HOUR;
  expect([await a.mark(1, "turn-1-3"), (await a.sent())[0]!.until]).toEqual([410, null]);

  const [evening] = (await overview(s)).visitors.evenings;
  expect(evening).toMatchObject({
    ...{ id: a.session, use: "not-yet", pictures: 5 },
    session: { photos: 0, thrown: 3, turns: 3, darts: 2, before: false },
  });
  const all = (await s.owner("GET", `/evenings/${a.session}`)).json<{
    session: object;
    pictures: { place: string }[];
  }>();
  expect(all.session).toMatchObject({ times: { throwing: 412, marking: 290 }, marks: [{ turn: 1, darts }, {}, {}] });
  expect(all.pictures.map((p) => p.place).sort()).toEqual(["turn-1-0", "turn-1-1", "turn-1-3", "turn-2-1", "turn-3-1"]);
});

it("keeps what kind of phone it was only after a yes that named it, with a picture, and until all of it is deleted", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const camera = { backs: 3, nth: 1, kind: "main", most: { width: 4000, height: 3000 } };
  const phone = {
    browser: "Chrome",
    browserVersion: "143",
    system: "Android",
    model: "Pixel 8 (EU)",
    inApp: false,
    camera,
  };
  const say = async (who: Awaited<ReturnType<typeof person>>, more: object = {}) =>
    (
      await s.ask("POST", "/sessions/times", who.auth, {
        session: who.session,
        photos: 9,
        phone: { ...phone, ...more },
      })
    ).statusCode;
  const shown = async (id: string) =>
    (await overview(s)).visitors.evenings.find((e) => e.id === id)!.session as { phone: unknown };
  const inFile = () => {
    const db = new DatabaseSync(join(s.base, "training", "training.db"));
    const all = db.prepare("SELECT before, times FROM board_sessions ORDER BY began").all();
    db.close();
    return JSON.stringify(all);
  };

  const old = await person(s, token, { text: 2 });
  await old.send("turn-1-1");
  expect(await say(old)).toBe(204);
  expect((await shown(old.session)).phone).toBe("old");
  s.clock.now += 1000;
  const a = await person(s, token, { text: 3, before: true });
  // Nothing was sent, so nothing is kept of it.
  expect(await say(a)).toBe(204);
  expect(inFile()).not.toContain("Pixel");
  const { camera: _, ...rest } = phone;
  await a.send("photo-1");
  await say(a);
  expect((await shown(a.session)).phone).toEqual(rest);
  await a.send("turn-1-1");
  await say(a);
  expect((await shown(a.session)).phone).toEqual(phone);
  // Nothing else gets in, such as the name of a camera or all that a browser says.
  for (const more of [
    { userAgent: "Mozilla/5.0" },
    { camera: { ...camera, label: "camera2 0, facing back" } },
    { browser: "Mozilla/5.0" },
    { model: "x; nl-nl; KPN" },
  ])
    expect(await say(a, more)).toBe(400);
  const { url } = (await s.owner("POST", "/download?whose=visitors")).json<{ url: string }>();
  const lists = [...unzip((await s.app.inject({ url })).rawPayload)].filter(([name]) => name.endsWith("session.jsonl"));
  expect(lists.map(([, data]) => JSON.parse(data.toString()) as object)).toEqual(
    expect.arrayContaining([
      { before: false, times: { photos: 9 }, phone: null },
      { before: true, times: { photos: 9 }, phone },
    ]),
  );

  // Without a picture of a turn nothing stays of its camera, also while a photo does. The empty board before it is no turn.
  await a.send("turn-1-0");
  const { pictures } = (await s.owner("GET", `/evenings/${a.session}`)).json<{
    pictures: { id: string; place: string }[];
  }>();
  await s.owner("DELETE", `/pictures/${pictures.find((p) => p.place === "turn-1-1")!.id}`);
  expect((await shown(a.session)).phone).toEqual(rest);
  expect(inFile()).not.toContain("backs");
  await say(a);
  expect(inFile()).not.toContain("backs");

  // At once, whoever deletes it: the row itself stays until the two days are over.
  await s.owner("DELETE", `/evenings/${a.session}`);
  s.clock.now += 1000;
  const b = await person(s, token, { text: 3, before: true });
  await b.send("photo-1");
  await say(b);
  expect(inFile()).toContain("Pixel");
  await s.ask("POST", "/sessions/delete", b.auth, { session: b.session });
  expect(inFile()).not.toContain("Pixel");
  expect(JSON.parse(inFile())).toEqual([expect.anything(), ...[1, 2].map(() => ({ before: 0, times: null }))]);
  expect(await say(b)).toBe(410);
});

const large = (bytes: number) => fakeJpeg(1600, 1600, { scans: [[...randomBytes(bytes)].map((b) => b % 250)] });

it("lets a whole club send from one address, and keeps nothing of who only looks", async () => {
  // The limits of a day are for visitors without a link.
  const s = await serve({
    visitors: { maxBytes: 50e6, asks: false, perDay: { phone: 4000, address: 4000, all: 4000 } },
  });
  const { token } = await makeLink(s, 100);
  const a = await person(s, token, { address: "1.1.1.1" });
  const again = async () => (await person(s, token, { key: a.key, address: "1.1.1.1" })).status;
  expect([await again(), await again(), await again()]).toEqual([201, 201, 429]);
  for (const place of ["photo-1", "photo-2"]) expect(await a.send(place, {}, large(5000))).toBe(201);
  for (let n = 0; n < 12; n++) {
    const b = await person(s, token, { address: "1.1.1.1" });
    expect([b.status, await b.send("photo-1", {}, large(5000))]).toEqual([201, 201]);
  }
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  const count = () =>
    db.prepare("SELECT (SELECT COUNT(*) FROM phones) + (SELECT COUNT(*) FROM board_sessions) AS n").get();
  const before = count();
  for (let i = 0; i < 3; i++) await s.ask("GET", "/sessions/open", `Link ${token}`, undefined, "2.2.2.2");
  expect(count()).toEqual(before);
  db.close();
});

it("leaves room for visitors who save pictures in games, however much comes in with sessions", async () => {
  const s = await serve({ visitors: { maxBytes: 5e6, asks: true, perDay: { phone: 4e6, address: 4e6, all: 4e6 } } });
  const { token } = await makeLink(s, 100);
  const a = await person(s, token);
  let sent = 0;
  for (const place of ["photo-1", "photo-2", "photo-3", "photo-4", "turn-1-0"])
    if ((await a.send(place, {}, large(1.2e6))) === 201) sent++;
  // Four fifths of it is for sessions.
  expect(sent).toBe(3);
  expect((await overview(s)).dartsRoom).toBeLessThan(1.2e6);
  expect((await person(s, token)).status).toBe(507);
  // Who began already goes on with what fits.
  expect((await person(s, token, a)).status).toBe(201);
  // A visitor in a game, who never saw a link.
  const ws = await s.app.injectWS("/ws");
  cleanup.push(() => ws.terminate());
  const clientId = await new Promise<string>((done) => {
    ws.on("message", (data: Buffer) => {
      const m = JSON.parse(data.toString()) as { type: string; clientId: string };
      if (m.type === "welcome") done(m.clientId);
    });
    ws.send(JSON.stringify({ type: "hello", protocol: 4, room: "ROOM22", role: "camera" }));
  });
  const key = newKey();
  expect((await s.ask("POST", "/phones/visitor", undefined, { key, room: "ROOM22", clientId })).statusCode).toBe(201);
  for (let i = 0; i < 3; i++) expect((await s.send(key, { board: around(1080) })).statusCode).toBe(201);
});

it("doesn't turn a phone on again that the owner turned off, by a yes to a session", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const own = await s.addPhone();
  // One that is on stays what it is.
  expect((await person(s, token, { key: own.key })).status).toBe(201);
  expect((await s.send(own.key)).statusCode).toBe(201);
  await s.owner("DELETE", `/phones/${own.id}`);
  expect((await person(s, token, { key: own.key })).status).toBe(403);
  expect((await s.send(own.key)).statusCode).toBe(401);
  // Another code turns all of his off.
  const friend = await s.addPhoneByLink(true);
  await s.stop();
  const later = await serve({ dir: s.base, code: "Another-Long-Code-99" });
  expect((await person(later, token, { key: friend.key })).status).toBe(403);
  expect((await later.send(friend.key)).statusCode).toBe(401);
});

it("never changes what the owner's own phones are for by what he chooses for a session", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const [friend, own] = [await s.addPhoneByLink(true), await s.addPhone()];
  const mark = (testOnly: boolean) => s.owner("PATCH", `/phones/${friend.id}`, { testOnly });
  await mark(true);
  for (const p of [friend, own]) expect((await s.send(p.key)).statusCode).toBe(201);
  const phones = async () =>
    (await s.owner("GET", "/"))
      .json<{ phones: { id: number; testOnly: boolean }[] }>()
      .phones.map((p) => [p.id, p.testOnly]);
  const before = await phones();
  const sessions = [await person(s, token, { key: friend.key }), await person(s, token, { key: own.key })];
  for (const p of sessions) expect(await p.send("photo-1")).toBe(201);
  const about = async (id: string) =>
    (await s.owner("GET", `/evenings/${id}`)).json<{
      version: number;
      visitors: { use: string; marked: number[]; open: number[] };
    }>();
  const choose = async (id: string, use: string) =>
    (await s.owner("PATCH", `/evenings/${id}`, { use, version: (await about(id)).version })).statusCode;
  const [theirs, mine] = sessions.map((p) => p.session) as [string, string];
  expect((await about(theirs)).visitors).toMatchObject({ marked: [friend.id], open: [] });
  expect((await about(mine)).visitors).toMatchObject({ marked: [], open: [own.id] });
  expect([await choose(theirs, "training"), await choose(theirs, "testing")]).toEqual([403, 204]);
  // The way round is closed too.
  expect(await choose(theirs, "training")).toBe(403);
  expect((await about(theirs)).visitors.use).toBe("testing");
  expect([await choose(mine, "testing"), await choose(mine, "training")]).toEqual([403, 204]);
  expect(await phones()).toEqual(before);
  // Only at the phone itself. Then he has to choose again for what it sent.
  await mark(false);
  expect((await about(theirs)).visitors.use).toBe("not-yet");
  expect(await choose(theirs, "training")).toBe(204);
  await mark(true);
  expect((await about(theirs)).visitors.use).toBe("not-yet");
});

it("takes no picture that says it's from before the session", async () => {
  const s = await serve();
  const a = await person(s, (await makeLink(s)).token);
  expect(await a.send("photo-1", { age: 60_000 })).toBe(201);
  expect(await a.send("photo-2", { age: HOUR })).toBe(410);
  // Older than any session can be.
  for (const age of [3 * DAY, 400 * DAY, 9e15]) expect(await a.send("photo-3", { age })).toBe(400);
  expect(s.files()).toHaveLength(1);
  // So everything can always be downloaded.
  const { url } = (await s.owner("POST", "/download?whose=visitors")).json<{ url: string }>();
  const all = await s.app.inject({ url });
  expect([all.statusCode, [...unzip(all.rawPayload).keys()].some((name) => name.endsWith("session.jsonl"))]).toEqual([
    200,
    true,
  ]);
});

it("forgets what was pointed out in a picture once another one takes its place", async () => {
  const s = await serve();
  const a = await person(s, (await makeLink(s)).token);
  for (const place of ["turn-1-1", "turn-1-2", "turn-2-1"]) await a.send(place);
  for (const place of ["turn-1-2", "turn-2-1"]) expect(await a.mark(Number(place[5]), place)).toBe(204);
  const marked = async () => (await a.sent())[0]!.turns;
  // Another picture of the same turn is no matter.
  await a.send("turn-1-1");
  expect(await marked()).toEqual([1, 2]);
  await a.send("turn-1-2");
  expect(await marked()).toEqual([2]);
  // Also when the owner deleted it in between.
  const { pictures } = (await s.owner("GET", `/evenings/${a.session}`)).json<{
    pictures: { id: string; place: string }[];
  }>();
  await s.owner("DELETE", `/pictures/${pictures.find((p) => p.place === "turn-2-1")!.id}`);
  await a.send("turn-2-1");
  expect(await marked()).toEqual([]);
});

it("makes no phone for somebody who asks for a session of another one", async () => {
  const s = await serve();
  const a = await person(s, (await makeLink(s)).token);
  await s.owner("DELETE", "/darts-link");
  const count = async () =>
    (await s.owner("GET", "/")).json<{ visitors: { phones: object[] } }>().visitors.phones.length;
  await makeLink(s);
  expect((await person(s, "any-text", { session: a.session })).status).toBe(409);
  expect(await count()).toBe(1);
});

it("counts the sessions of which there is nothing once their time is over", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const [a] = [await person(s, token), await person(s, token), await person(s, token)];
  await a.send("turn-1-1");
  expect((await overview(s)).dartsLink).toMatchObject({ used: 3, complete: 0, busy: 3, nothing: 0 });
  s.clock.now += 3 * HOUR;
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 1, busy: 0, nothing: 2 });
  s.clock.now += 2 * DAY;
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 1, busy: 0, nothing: 2 });
});

it("brings nothing back of a session that was deleted", async () => {
  const s = await serve();
  const a = await person(s, (await makeLink(s)).token, { before: true });
  expect(await a.send("photo-1")).toBe(201);
  await s.owner("DELETE", `/evenings/${a.session}`);
  expect([await a.send("photo-2"), await a.mark(1, "turn-1-1")]).toEqual([410, 410]);
  // Also what was on its way when its user deleted everything of the phone.
  const b = await person(s, (await overview(s)).dartsLink!.token, { key: a.key });
  await b.send("photo-1");
  await s.ask("DELETE", "/phone/pictures", a.auth);
  expect(await b.send("photo-2")).toBe(410);
  expect(s.files()).toEqual([]);
  // After a year all of it goes by itself.
  const c = await person(s, (await overview(s)).dartsLink!.token);
  await c.send("turn-1-1");
  await c.mark(1, "turn-1-1");
  await s.stop();
  const later = await serve({ dir: s.base, now: START + 366 * DAY });
  await expect.poll(() => later.files()).toEqual([]);
  await later.stop();
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  for (const table of ["board_pictures", "board_marks", "evenings"])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
  db.close();
});

it("says of each session who was named before its own yes", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const a = await person(s, token, { text: 3, ai: "One and Another" });
  await a.send("photo-1");
  s.clock.now += 1000;
  const b = await person(s, token, { key: a.key });
  await b.send("photo-1");
  expect((await b.sent()).map((x) => x.ai)).toEqual([null, "One and Another"]);
});

it("downloads nothing of a session that somebody skips, and takes what was deleted or not allowed any more out of the copy", async () => {
  const s = await serve();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const { token } = await makeLink(s);
  const named = { text: 3, ai: "One and Another" };
  const [a, b] = [await person(s, token, named), await person(s, token, named)];
  for (const p of [a, b]) for (const place of ["photo-1", "turn-1-1"]) await p.send(place);
  const choose = async (id: string, use: string) => {
    const { version } = (await overview(s)).visitors.evenings.find((e) => e.id === id)!;
    expect((await s.owner("PATCH", `/evenings/${id}`, { use, version })).statusCode).toBe(204);
  };
  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const run = async (...skip: string[]) => {
    const said: string[] = [];
    await fetchEvenings({ server, code: CODE, to, going: true, skip, say: (line) => said.push(line) });
    return said;
  };
  const where = (id: string) =>
    ["training", "test-only", "visitors"].filter((kind) => readdirSync(join(to, kind)).some((f) => f.endsWith(id)));
  const trained = async (id: string) =>
    (await s.owner("GET", `/evenings/${id}`)).json<{ visitors: { trained: object[] } }>().visitors.trained;
  const mayAiSee = (kind: string, id: string) => {
    const lines = readFileSync(join(to, kind, `2026-12-23-${id}`, "pictures.jsonl"), "utf8")
      .trim()
      .split("\n");
    return [...new Set(lines.map((l) => (JSON.parse(l) as { ai: string }).ai))];
  };
  const images = (kind: string, id: string) =>
    readdirSync(join(to, kind, `2026-12-23-${id}`)).filter((f) => f.endsWith(".jpg"));

  await choose(b.session, "testing");
  await run();
  expect([where(a.session), where(b.session)]).toEqual([["visitors"], ["test-only"]]);
  // Chosen for training meanwhile. Nothing is fetched, so the phone is free to become a test.
  await choose(a.session, "training");
  await choose(b.session, "training");
  const said = await run(a.session, b.session);
  for (const { session: id } of [a, b])
    expect(said.filter((line) => line.includes(`changed on the server and skipped: ${id}`))).toHaveLength(1);
  expect(said.join()).not.toContain("may be seen by an AI service");
  // The copy that went back says itself too that nobody may look at it now.
  expect(mayAiSee("visitors", b.session)).toEqual(["not-yet"]);
  expect(readFileSync(join(to, "summary.txt"), "utf8")).not.toContain("may be seen by an AI service");
  expect([where(a.session), where(b.session)]).toEqual([["visitors"], ["visitors"]]);
  expect([await trained(a.session), await trained(b.session)]).toEqual([[], []]);
  expect(readFileSync(join(to, "visitors-test.txt"), "utf8")).toBe("");
  // The next run without it fetches them after all.
  await run(b.session);
  expect([where(a.session), where(b.session)]).toEqual([["training"], ["visitors"]]);
  expect(await trained(a.session)).toHaveLength(1);
  expect(mayAiSee("training", a.session)).toEqual(["yes"]);

  // One picture: nobody can say here which one, so nothing of it may be used until it's fetched again.
  const { pictures } = (await s.owner("GET", `/evenings/${a.session}`)).json<{ pictures: { id: string }[] }>();
  await s.owner("DELETE", `/pictures/${pictures[0]!.id}`);
  await run(a.session, b.session);
  expect([where(a.session), images("visitors", a.session)]).toEqual([
    ["visitors"],
    [expect.anything(), expect.anything()],
  ]);
  expect(readFileSync(join(to, "visitors-allowed.txt"), "utf8")).toBe("");
  expect(mayAiSee("visitors", a.session)).toEqual(["not-yet"]);
  // All of it by its own user.
  await s.ask("POST", "/sessions/delete", b.auth, { session: b.session });
  await run(a.session, b.session);
  expect(where(b.session)).toEqual([]);
  await run();
  expect([where(a.session), images("training", a.session)]).toEqual([["training"], [expect.anything()]]);
  expect(await run(a.session)).toEqual(["Nothing new."]);
});

it("gives a session of a phone that is only for testing to testing, and the marks go along to the script's folders", async () => {
  const s = await serve();
  await s.app.listen({ port: 0, host: "127.0.0.1" });
  const friend = await s.addPhoneByLink(true);
  await s.owner("PATCH", `/phones/${friend.id}`, { testOnly: true });
  const { token } = await makeLink(s);
  const [a, b] = [await person(s, token, { key: friend.key }), await person(s, token, { before: true })];
  for (const p of [a, b]) {
    for (const place of ["photo-1", "turn-1-1"]) expect(await p.send(place)).toBe(201);
    expect(
      await p.mark(1, "turn-1-1", { darts: [{ marks: [{ why: "first", mark: { is: "seen", x: 9, y: 9 } }] }] }),
    ).toBe(204);
  }
  const choose = async (id: string, use: string) => {
    const { version } = (await overview(s)).visitors.evenings.find((e) => e.id === id)!;
    return (await s.owner("PATCH", `/evenings/${id}`, { use, version })).statusCode;
  };
  expect(await choose(a.session, "training")).toBe(403);
  expect(await choose(a.session, "testing")).toBe(204);
  expect(await choose(b.session, "training")).toBe(204);

  const to = mkdtempSync(join(tmpdir(), "knurl-fetched-"));
  cleanup.push(() => rmSync(to, { recursive: true, force: true }));
  const server = `http://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
  const said: string[] = [];
  const run = () => fetchEvenings({ server, code: CODE, to, going: true, say: (line) => said.push(line) });
  const read = (kind: string, id: string, file: string) =>
    readFileSync(join(to, kind, `2026-12-23-${id}`, file), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  await run();
  expect(said.join()).toContain("board session · phone A: 2 pictures");
  expect(read("test-only", a.session, "session.jsonl")).toEqual([{ before: false, times: null, phone: null }]);
  const [mark] = read("training", b.session, "marks.jsonl");
  const pictures = read("training", b.session, "pictures.jsonl");
  expect(pictures.map((p) => p.place)).toEqual(["photo-1", "turn-1-1"]);
  expect(pictures[0]).toMatchObject({ from: { width: 2160, height: 3840 }, width: 1600 });
  expect(mark).toMatchObject({ turn: 0, file: pictures[1]!.file, darts: [{ marks: [{ why: "first" }] }] });
  // It has to be looked at again: the copy goes aside, with the marks.
  await choose(b.session, "not-yet");
  await fetchEvenings({ server, code: CODE, to, say: () => undefined });
  expect(readdirSync(join(to, "training"))).toEqual([]);
  expect(read("visitors", b.session, "marks.jsonl")).toHaveLength(1);
});
