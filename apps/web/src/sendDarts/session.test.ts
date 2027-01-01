import { unpackBoardPicture, type BoardPicture } from "@knurl/protocol/board-session";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Cupboard, KeptPicture, KeptSession } from "./kept";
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
    labels: () => Promise.resolve([...pictures.values()].map(({ id, turn, place, at }) => ({ id, turn, place, at }))),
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
    if (path !== "/sessions") return Promise.resolve(new Response(null, { status: 204 }));
    if (begins === "offline") return Promise.reject(new TypeError("no network"));
    return answer(begins, begins === 201 ? { deletes: 4, takes: 1, until: 2 } : { error: "no" });
  });
  return { asked, got, says, begin: (next: number | "offline") => void (begins = next) };
}

const seen = { board: null, tips: [], model: "knurl-darts-0.5.0.onnx", from: { width: 2160, height: 3840 } };
const picture = (n = 1) => ({ jpeg: new Uint8Array([n]).buffer, seen, at: clock });
const calm = () => vi.advanceTimersByTimeAsync(10);
async function begun(before = false) {
  const s = server();
  const cupboard = memory();
  const options = { cupboard, key: () => Promise.resolve("the-key"), now: () => clock };
  const session = new SendDarts(options);
  await session.begin("the-link", before);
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
    await expect(session.begin("the-link", false)).rejects.toThrow();
    expect([cupboard.kept(), session.get().session]).toEqual([null, null]);
  }
  // The answer got lost: it asked for the same session.
  const [first, second] = s.asked.slice(-2);
  expect([first!.auth, first!.body.session]).toEqual(["Link the-link", second!.body.session]);
});

it("sends a photo at once, and those of the turns only when somebody has seen them all", async () => {
  const { s, session, cupboard } = await begun();
  await session.addPhoto("photo-1", picture());
  await calm();
  expect(s.got.map((p) => p.place)).toEqual(["photo-1"]);
  await session.addEmpty(picture());
  for (const turn of [1, 1, 2]) await session.addOfTurn(turn, picture());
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
    ["before", 60_000],
    ["turn-1-1", 60_000],
    ["turn-2-1", 60_000],
  ]);
  expect([cupboard.pictures.size, session.get().session!.sent]).toEqual([
    0,
    ["photo-1", "before", "turn-1-1", "turn-2-1"],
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
  expect(await next.open()).toMatchObject({ step: "throw", small: true });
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

it("deletes from the phone first, and then from the server", async () => {
  const { s, session, cupboard } = await begun();
  const { id } = session.get().session!;
  await session.addOfTurn(1, picture());
  await session.deleteSession(id, "the-key");
  expect([cupboard.pictures.size, cupboard.kept()]).toEqual([0, null]);
  expect(s.asked.at(-1)).toMatchObject({ path: "/sessions/delete", auth: "Bearer the-key", body: { session: id } });
});
