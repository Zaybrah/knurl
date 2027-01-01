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
import { cleanup, CODE, HOUR, START, start } from "./test-server";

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
  dartsLink: { token: string; most: number; used: number; complete: number; unfinished: number; busy: number } | null;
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
  { key = newKey(), session = newId(), before = false, address = "" } = {},
) {
  const res = await s.ask("POST", "/sessions", `Link ${token}`, { key, session, before }, address);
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
        sessions: { id: string; until: number | null; takes: number | null; places: string[]; turns: number[] }[];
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

it("takes pictures of two hours, and marks for two days more", async () => {
  const s = await serve();
  const { token } = await makeLink(s);
  const a = await person(s, token);
  for (const place of ["before", "turn-1-1", "turn-1-3", "turn-2-1"]) expect(await a.send(place)).toBe(201);
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 0, unfinished: 0, busy: 1 });
  s.clock.now += 3 * HOUR;
  // Made in time, and sent later.
  expect(await a.send("turn-3-1", { age: 2 * HOUR })).toBe(201);
  expect(await a.send("turn-4-1")).toBe(410);
  expect((await overview(s)).dartsLink).toMatchObject({ unfinished: 1, busy: 0 });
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
  expect((await overview(s)).dartsLink).toMatchObject({ complete: 1, unfinished: 0 });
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
  expect(all.pictures.map((p) => p.place).sort()).toEqual(["before", "turn-1-1", "turn-1-3", "turn-2-1", "turn-3-1"]);
});

it("has limits for a phone, a home and a session, and keeps nothing of who only looks", async () => {
  const s = await serve({ visitors: { maxBytes: 50e6, asks: false, perDay: { phone: 4000, address: 1e6, all: 1e6 } } });
  const { token } = await makeLink(s, 100);
  const a = await person(s, token, { address: "1.1.1.1" });
  const again = async () => (await person(s, token, { key: a.key, address: "1.1.1.1" })).status;
  expect([await again(), await again(), await again()]).toEqual([201, 201, 429]);
  const large = () => fakeJpeg(1600, 1600, { scans: [[...randomBytes(5000)].map((b) => b % 250)] });
  expect(await a.send("photo-1", {}, large())).toBe(201);
  expect(await a.send("photo-2", {}, large())).toBe(429);
  for (let n = 1; n < 5; n++) expect((await person(s, token, { address: "1.1.1.1" })).status).toBe(201);
  expect((await person(s, token, { address: "1.1.1.1" })).status).toBe(429);
  const db = new DatabaseSync(join(s.base, "training", "training.db"));
  const count = () =>
    db.prepare("SELECT (SELECT COUNT(*) FROM phones) + (SELECT COUNT(*) FROM board_sessions) AS n").get();
  const before = count();
  for (let i = 0; i < 3; i++) await s.ask("GET", "/sessions/open", `Link ${token}`, undefined, "2.2.2.2");
  expect(count()).toEqual(before);
  db.close();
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
  expect(read("test-only", a.session, "session.jsonl")).toEqual([{ before: false, times: null }]);
  const [mark] = read("training", b.session, "marks.jsonl");
  const pictures = read("training", b.session, "pictures.jsonl");
  expect(pictures.map((p) => p.place)).toEqual(["photo-1", "turn-1-1"]);
  expect(mark).toMatchObject({ turn: 0, file: pictures[1]!.file, darts: [{ marks: [{ why: "first" }] }] });
  // It has to be looked at again: the copy goes aside, with the marks.
  await choose(b.session, "not-yet");
  await fetchEvenings({ server, code: CODE, to, say: () => undefined });
  expect(readdirSync(join(to, "training"))).toEqual([]);
  expect(read("visitors", b.session, "marks.jsonl")).toHaveLength(1);
});
