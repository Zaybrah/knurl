import { unpackBoardPicture, type BoardPicture } from "@knurl/protocol/board-session";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { labelOf, type Cupboard, type KeptPicture, type KeptSession } from "./kept";
import { SendDarts } from "./session";

const HOUR = 3_600_000;
let clock = 1_000_000;
beforeEach(() => {
  clock = 1_000_000;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function memory(): Cupboard & { pictures: Map<number, KeptPicture>; kept: () => KeptSession | null } {
  const pictures = new Map<number, KeptPicture>();
  let session: KeptSession | null = null;
  return {
    pictures,
    kept: () => session,
    session: () => Promise.resolve(session && structuredClone(session)),
    saveSession: (s) => Promise.resolve(void (session = structuredClone(s))),
    labels: () => Promise.resolve([...pictures.values()].map(labelOf)),
    read: (id) => Promise.resolve(pictures.get(id)),
    save: (p) => Promise.resolve(void pictures.set(p.id, p)),
    remove: (ids) => Promise.resolve(ids.forEach((id) => pictures.delete(id))),
    clear: () => {
      pictures.clear();
      session = null;
      return Promise.resolve();
    },
  };
}

/** A server that answers as it is told. `says`: the status of the next pictures; without it all are fine. */
function server() {
  const asked: { path: string; auth: string; body: Record<string, unknown> }[] = [];
  const got: BoardPicture[] = [];
  let deletes: number | "offline" = 204;
  const says: (number | "offline")[] = [];
  let begins: number | "offline" = 201;
  const answer = (status: number, body: object, headers: Record<string, string> = {}) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).authorization!;
    const path = url.replace("/api/training", "");
    if (path === "/sessions/pictures") {
      const status = says.shift() ?? 201;
      if (status === "offline") return Promise.reject(new TypeError("no network"));
      if (status === 201) got.push(unpackBoardPicture(init.body as Uint8Array)!.info);
      return answer(status, status === 201 ? { deletes: 4 } : { error: "no" }, { "retry-after": "60" });
    }
    asked.push({ path, auth, body: JSON.parse((init.body as string | undefined) ?? "{}") as Record<string, unknown> });
    if (path === "/sessions/delete" && deletes !== 204)
      return deletes === "offline" ? Promise.reject(new TypeError("no network")) : answer(deletes, { error: "no" });
    if (path !== "/sessions") return Promise.resolve(new Response(null, { status: 204 }));
    if (begins === "offline") return Promise.reject(new TypeError("no network"));
    return answer(begins, begins === 201 ? { deletes: 4, takes: 1, until: 2 } : { error: "no" });
  });
  return {
    ...{ asked, got, says },
    begin: (next: number | "offline") => void (begins = next),
    delete: (next: number | "offline") => void (deletes = next),
  };
}

const seen = { board: null, tips: [], model: "knurl-darts-0.5.0.onnx", from: { width: 2160, height: 3840 } };
const picture = (n = 1) => ({ jpeg: new Uint8Array([n]).buffer, seen, at: clock });
const TOLD = { text: 2, ai: "One and Another" };
const calm = () => vi.advanceTimersByTimeAsync(10);
async function begun(before = false, text = 2) {
  const s = server();
  const cupboard = memory();
  const phone = () => Promise.resolve({ browser: "Chrome" as const, inApp: false });
  const options = { cupboard, key: () => Promise.resolve("the-key"), now: () => clock, phone };
  const session = new SendDarts(options);
  await session.begin("the-link", before, { ...TOLD, text });
  return {
    s,
    cupboard,
    session,
    again: (wasClosed = false) => new SendDarts({ ...options, wasClosed: () => wasClosed }),
  };
}

it("begins only after a yes, and keeps nothing when that doesn't work", async () => {
  const s = server();
  const cupboard = memory();
  const session = new SendDarts({ cupboard, key: () => Promise.resolve("the-key"), now: () => clock });
  expect(await session.open()).toBeNull();
  expect(s.asked).toEqual([]);
  for (const status of [410, "offline"] as const) {
    s.begin(status);
    await expect(session.begin("the-link", false, TOLD)).rejects.toThrow();
    expect([cupboard.kept(), session.get().session]).toEqual([null, null]);
  }
  // The answer got lost: it asked for the same session.
  const [first, second] = s.asked.slice(-2);
  expect([first!.auth, first!.body.session]).toEqual(["Link the-link", second!.body.session]);
  expect(second!.body.told).toEqual(TOLD);
});

it("sends a photo at once, and those of the turns only when somebody has seen them all", async () => {
  const { s, session, cupboard } = await begun();
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(s.got.map((p) => p.place)).toEqual(["photo-1"]);
  for (const turn of [1, 1, 2]) {
    await session.addEmpty(turn, picture());
    await session.addOfTurn(turn, picture());
  }
  // Nobody threw any more after this one.
  await session.addEmpty(3, picture());
  clock += 60_000;
  await calm();
  expect(s.got).toHaveLength(1);
  expect(session.get().waiting).toBe(0);
  // One is deleted before anything went.
  await session.remove([session.ofTurn(1)[0]!.id]);
  await session.took("throwing", 61_000);
  await session.sendTurns();
  await calm();
  expect(s.got.map((p) => [p.place, p.age])).toEqual([
    ["photo-1", 0],
    ["turn-1-0", 60_000],
    ["turn-1-1", 60_000],
    ["turn-2-0", 60_000],
    ["turn-2-1", 60_000],
  ]);
  expect([cupboard.pictures.size, session.get().session!.sent]).toEqual([
    0,
    ["photo-1", "turn-1-0", "turn-1-1", "turn-2-0", "turn-2-1"],
  ]);
  expect(s.asked.at(-1)).toMatchObject({ path: "/sessions/times", body: { throwing: 61 } });
});

it("keeps at most five pictures of a turn, and always the first and the last", async () => {
  const { session } = await begun();
  const times = [0, 9000, 18_000, 19_000, 30_000, 40_000, 50_000];
  for (const t of times) {
    clock = 1_000_000 + t;
    await session.addOfTurn(1, picture());
  }
  expect(session.ofTurn(1).map((p) => p.at - 1_000_000)).toEqual([0, 19_000, 30_000, 40_000, 50_000]);
  // A sharper one of the same darts.
  clock += 300;
  await session.addOfTurn(1, picture(), true);
  expect(session.ofTurn(1).map((p) => p.at - 1_000_000)).toEqual([0, 19_000, 30_000, 40_000, 50_300]);
});

it("goes on after the page was closed, and with the usual picture when the browser did that", async () => {
  const { s, session, cupboard, again } = await begun();
  s.says.push("offline");
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(session.get()).toMatchObject({ trouble: "offline", waiting: 1 });
  await session.addOfTurn(1, picture());
  await session.change({ step: "throw" });
  session.stop();
  clock += HOUR;
  const next = again(true);
  // What came in between nobody knows, so the turn that has a picture is over.
  expect(await next.open()).toMatchObject({ step: "throw", small: true, turn: 2, doubts: "kept" });
  await calm();
  expect(s.got).toMatchObject([{ place: "photo-1", age: HOUR }]);
  expect(next.ofTurn(1)).toHaveLength(1);
  // A number that isn't used: otherwise it would take the place of another one.
  await next.addOfTurn(1, picture());
  expect(new Set(next.get().pictures.map((p) => p.id)).size).toBe(2);
  next.stop();
  // After two days all of it goes, without anything that is sent.
  clock += 50 * HOUR;
  expect(await again().open()).toBeNull();
  expect([cupboard.pictures.size, cupboard.kept(), s.got.length]).toEqual([0, null, 1]);
});

it("keeps nothing longer than two days, and nothing that was made after the two hours", async () => {
  const { s, session, cupboard, again } = await begun();
  await session.addOfTurn(1, picture());
  clock += 1.5 * HOUR;
  await session.addOfTurn(2, picture());
  clock += HOUR;
  // The server would say that it's over, and then nothing of it would go.
  await session.addOfTurn(3, picture());
  expect(session.get().pictures.map((p) => p.turn)).toEqual([1, 2]);
  session.stop();
  clock = 1_000_000 + 48.5 * HOUR;
  const next = again();
  await next.open();
  expect([next.get().pictures.map((p) => p.turn), cupboard.pictures.size]).toEqual([[2], 1]);
  await next.sendTurns();
  await calm();
  expect(s.got.map((p) => p.place)).toEqual(["turn-2-1"]);
});

it("tries again by itself without a connection, and waits for a limit of a minute", async () => {
  const { s, session } = await begun();
  s.says.push("offline", 502, 429);
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(session.get().trouble).toBe("offline");
  await vi.advanceTimersByTimeAsync(5000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(s.got).toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(s.got).toHaveLength(1);
  expect(session.get()).toMatchObject({ trouble: null, waiting: 0 });
});

it("says why nothing goes any more, and deletes here what will never go", async () => {
  for (const [status, trouble, left] of [
    [410, "closed", 0],
    [507, "full", 2],
    [413, "enough", 2],
  ] as const) {
    const { s, session, cupboard } = await begun();
    s.says.push(status);
    await session.addOfTurn(1, picture());
    await session.addPhoto("photo-1", picture());
    await calm();
    expect([session.get().trouble, cupboard.pictures.size]).toEqual([trouble, left]);
    session.stop();
  }
});

it("comes in again when somebody stopped the phone meanwhile, and once only", async () => {
  const { s, session } = await begun();
  const { id } = session.get().session!;
  s.says.push(401);
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(s.asked.at(-1)).toMatchObject({
    path: "/sessions",
    auth: "Link the-link",
    body: { key: "the-key", session: id },
  });
  expect(s.got).toHaveLength(1);
  // The owner removed it.
  s.says.push(401);
  s.begin(403);
  await session.addPhoto("photo-2", picture());
  await calm();
  expect([session.get().trouble, s.got.length]).toEqual(["closed", 1]);
});

it("goes on after a reload with the turn that had nothing yet, or looks at them after the last one", async () => {
  const { session, again } = await begun();
  await session.change({ step: "throw", turn: 3 });
  await session.addOfTurn(2, picture());
  await session.addEmpty(3, picture());
  const next = again();
  expect(await next.open()).toMatchObject({ step: "throw", turn: 3, doubts: "again" });
  // Once the board was empty before a turn, there is no doubt any more.
  await next.addEmpty(3, picture());
  expect(next.get().session).toMatchObject({ turn: 3, doubts: null });
  await session.change({ turn: 5 });
  await session.addOfTurn(5, picture());
  expect(await again().open()).toMatchObject({ step: "look", turn: 6 });
});

it("never takes a turn again that was sent, also not after all pictures of the next ones were deleted", async () => {
  const { s, session } = await begun();
  for (const turn of [1, 2]) await session.addOfTurn(turn, picture());
  await session.sendTurns();
  await calm();
  await session.throwMore();
  expect(session.get().session).toMatchObject({ step: "stand", turn: 3, turns: 7 });
  await session.addOfTurn(3, picture());
  await session.remove(session.ofTurn(3).map((p) => p.id));
  await session.throwMore();
  expect(session.get().session).toMatchObject({ turn: 3, turns: 7 });
  await session.change({ turn: 18 });
  await session.throwMore();
  expect(session.get().session).toMatchObject({ turn: 18, turns: 20 });
  await session.change({ turn: 21 });
  expect(session.nextTurn()).toBeNull();
  expect(s.got.map((p) => p.place)).toEqual(["turn-1-1", "turn-2-1"]);
});

it("says on what kind of phone it was after the first picture, and with which camera after the first turn", async () => {
  const camera = { backs: 3, nth: 1, kind: "main" as const };
  const { s, session, cupboard } = await begun(false, 3);
  const said = () => s.asked.filter((a) => a.path === "/sessions/times").map((a) => a.body.phone);
  const phone = { browser: "Chrome", inApp: false };
  await session.usedCamera(() => Promise.resolve(camera));
  await calm();
  expect(said()).toEqual([]);
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(said()).toEqual([phone]);
  await session.addOfTurn(1, picture());
  await calm();
  expect(said()).toHaveLength(1);
  await session.sendTurns();
  await calm();
  expect(said().at(-1)).toEqual({ ...phone, camera });

  // A yes to the text from before that. Nothing is even asked.
  const old = await begun(false, 2);
  const ask = vi.fn(() => Promise.resolve(camera));
  await old.session.usedCamera(ask);
  await old.session.addOfTurn(1, picture());
  await old.session.took("throwing", 5000);
  await old.session.sendTurns();
  await calm();
  expect(ask).not.toHaveBeenCalled();
  expect(old.s.asked.at(-1)).toMatchObject({ path: "/sessions/times", body: { throwing: 5 } });
  expect(JSON.stringify([old.s.asked, old.cupboard.kept()])).not.toMatch(/browser|backs/);
  expect(cupboard.kept()!.camera).toEqual(camera);
});

it("keeps the doubt about the darts in the board for five more turns", async () => {
  const { session } = await begun();
  await session.addOfTurn(5, picture());
  await session.change({ turn: 6, doubts: "kept" });
  await session.throwMore();
  expect(session.get().session).toMatchObject({ step: "stand", turn: 6, doubts: "next" });
  // Once the board was empty there is none.
  await session.addEmpty(6, picture());
  await session.throwMore();
  expect(session.get().session).toMatchObject({ doubts: null });
});

it("sends nothing until the last picture of the camera is kept, so that somebody saw all of them", async () => {
  const { s, session } = await begun();
  await session.addOfTurn(1, picture());
  let done = () => undefined as void;
  void session.saved(new Promise<void>((resolve) => (done = resolve)));
  expect(session.get().saving).toBe(true);
  await session.sendTurns();
  await calm();
  expect(s.got).toEqual([]);
  await session.addOfTurn(1, picture());
  done();
  await calm();
  expect(session.get().saving).toBe(false);
  await session.sendTurns();
  await calm();
  expect(s.got.map((p) => p.place)).toEqual(["turn-1-1", "turn-1-2"]);
});

it("stops some minutes before the server does", async () => {
  const { session } = await begun();
  clock += 1.9 * HOUR;
  await session.addOfTurn(1, picture());
  clock += 0.08 * HOUR;
  await session.addOfTurn(2, picture());
  expect(session.get().pictures.map((p) => p.turn)).toEqual([1]);
});

it("doesn't bring a picture back that somebody deletes while the others get their place", async () => {
  const { s, session, cupboard } = await begun();
  for (const turn of [1, 2]) await session.addOfTurn(turn, picture());
  const [id] = session.ofTurn(2).map((p) => p.id);
  const read = cupboard.read;
  cupboard.read = async (which) => {
    const found = await read(which);
    if (which === id) void session.remove([id]);
    return found;
  };
  await session.sendTurns();
  await calm();
  expect([s.got.map((p) => p.place), cupboard.pictures.size]).toEqual([["turn-1-1"], 0]);
});

it("keeps what the server doesn't take, sends the rest, and tries it again when somebody asks", async () => {
  const { s, session, cupboard } = await begun();
  s.says.push(400);
  await session.addPhoto("photo-1", picture());
  await calm();
  expect([session.get().trouble, cupboard.pictures.size]).toEqual(["refused", 1]);
  await session.addPhoto("photo-2", picture());
  await calm();
  expect([s.got.map((p) => p.place), session.get().trouble]).toEqual([["photo-2"], "refused"]);
  session.tryAgain();
  await calm();
  expect([s.got.map((p) => p.place), session.get().trouble, cupboard.pictures.size]).toEqual([
    ["photo-2", "photo-1"],
    null,
    0,
  ]);
});

it("says of which turns there is a picture that isn't sent", async () => {
  const { session } = await begun();
  await session.addOfTurn(1, picture());
  await session.sendTurns();
  await calm();
  // Nobody threw in the third one, or nothing was seen of it.
  for (const turn of [2, 3, 4]) await session.addEmpty(turn, picture());
  for (const turn of [2, 2, 4]) await session.addOfTurn(turn, picture());
  expect(session.turnsHere()).toEqual([2, 4]);
});

it("forgets a session only once the server has deleted it, and sends nothing after somebody wanted that", async () => {
  const { s, session, cupboard, again } = await begun();
  const { id } = session.get().session!;
  await session.addOfTurn(1, picture());
  s.says.push("offline");
  await session.addPhoto("photo-1", picture());
  await calm();
  s.delete("offline");
  const asks = session.deleteSession(id, "the-key");
  await expect(asks).rejects.toThrow();
  // All of it is still there, and waits: also when there is a connection again.
  session.tryAgain();
  await vi.advanceTimersByTimeAsync(HOUR);
  expect([session.get().session?.id, cupboard.kept()?.id, session.ofTurn(1).length]).toEqual([id, id, 1]);
  expect([s.got, session.get().trouble]).toEqual([[], "held"]);
  session.stop();
  const next = again();
  await next.open();
  next.tryAgain();
  await calm();
  expect([s.got, next.get().trouble]).toEqual([[], "held"]);
  await next.sendAfterAll();
  await calm();
  expect([s.got.map((p) => p.place), next.get().trouble]).toEqual([["photo-1"], null]);
  s.delete(204);
  await next.deleteSession(id, "the-key");
  expect([cupboard.pictures.size, cupboard.kept()]).toEqual([0, null]);
  expect(s.asked.at(-1)).toMatchObject({ path: "/sessions/delete", auth: "Bearer the-key", body: { session: id } });
});
