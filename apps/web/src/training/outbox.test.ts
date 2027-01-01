import { toldInHeader, unpackPicture } from "@knurl/protocol/training";
import { unpackLog } from "@knurl/protocol/training-log";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox, type OutboxOptions, type Shelf, type Waiting, type WaitingLog, type WaitingPicture } from "./outbox";

beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 20) }));
afterEach(() => void vi.useRealTimers());

function memory() {
  const kept = new Map<number, { item: Waiting; about: Omit<Awaited<ReturnType<Shelf["add"]>>, "id"> }>();
  let next = 1;
  const label = (id: number) => ({ id, ...kept.get(id)!.about });
  const shelf: Shelf = {
    add: (item, about) => {
      kept.set(next, { item, about });
      return Promise.resolve(label(next++));
    },
    list: () => Promise.resolve([...kept.keys()].map(label)),
    read: (id) => Promise.resolve(kept.get(id)?.item),
    remove: (ids) => {
      ids.forEach((id) => kept.delete(id));
      return Promise.resolve();
    },
  };
  return { kept, shelf };
}

const picture = (turn: number, why: "dart" | "person" = "dart", bytes = 1000, deletes = 0): WaitingPicture => ({
  info: {
    ...{ room: "ROOM22", game: "g1", turn, why, board: null, tips: [], moved: false, deletes },
    ...{ model: "knurl-darts-0.1.0.onnx", app: "abc1234" },
  },
  at: Date.now(),
  jpeg: new ArrayBuffer(bytes),
});

/** A part of the log. `nth` is in its text, to know it again. */
const part = (nth: number, bytes = 1000, deletes = 0): WaitingLog => ({
  log: { room: "ROOM22", game: "g1", deletes },
  at: Date.now(),
  text: String(nth).padEnd(bytes, "."),
});
const nthOf = (item: Waiting) => ("log" in item ? `log ${parseInt(item.text)}` : item.info.turn);

type Answer =
  | number
  /** `text`: from something else than Knurl. `never`: the headers come, and the rest doesn't. */
  | { status: number; after?: number; retry?: number; deletes?: number; text?: string; never?: boolean }
  | "offline";
/** A server that answers so; after the last answer it keeps giving that one. */
function outbox(answers: Answer[] = [201], more: Partial<OutboxOptions> = {}) {
  const { kept, shelf } = memory();
  const asked: { turn: number | string; age: number; key: string; priority: string | undefined }[] = [];
  let going = 0;
  let most = 0;
  const box = new Outbox({
    shelf,
    key: () => "k1",
    fetch: async (url, init) => {
      const log = url === "/api/training/logs" ? unpackLog(init!.body as Uint8Array)! : null;
      const info = log?.info ?? unpackPicture(init!.body as Uint8Array)!.info;
      const turn = log ? `log ${parseInt(new TextDecoder().decode(log.lines))}` : (info as { turn: number }).turn;
      const key = (init!.headers as Record<string, string>).authorization!;
      asked.push({ turn, age: info.age, key, priority: init!.priority });
      most = Math.max(most, ++going);
      const a = answers.length > 1 ? answers.shift()! : answers[0]!;
      const {
        status,
        after = 0,
        retry,
        deletes,
        text,
        never,
      } = typeof a === "object" ? a : { status: a === "offline" ? 0 : a };
      try {
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, after);
          init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        });
      } finally {
        going--;
      }
      if (!status) throw new TypeError("no connection");
      const headers = retry ? { "retry-after": String(retry) } : undefined;
      const json = { ...(status >= 400 && { error: "no" }), ...(deletes !== undefined && { deletes }) };
      const res = new Response(text ?? JSON.stringify(json), { status, ...(headers && { headers }) });
      if (never)
        res.text = () =>
          new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      return res;
    },
    ...more,
  });
  box.start();
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return { box, kept, shelf, asked, settle, most: () => most, turns: () => asked.map((a) => a.turn) };
}
const playing = { dartsWait: false, playing: true };

describe("what the yes was to", () => {
  it("stays with a picture and a log from when they were made, whatever somebody says yes to while they wait", async () => {
    const said: object[] = [];
    const { shelf } = memory();
    const page = (told?: { text: number; ai: string | null }) =>
      new Outbox({
        ...{ shelf, key: () => "k1", told },
        fetch: (_, init) => {
          said.push(toldInHeader((init!.headers as Record<string, string>)["knurl-told"]));
          return Promise.resolve(new Response("{}", { status: 201 }));
        },
      });
    // Nothing goes yet: there is no connection, or a game is on.
    await page().add(picture(1));
    const [one, other] = [
      { text: 2, ai: "Één and Another" },
      { text: 2, ai: "Somebody Else" },
    ];
    await page(one).add(part(1));
    const now = page(other);
    await now.add(picture(2));
    now.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual([{ text: 1, ai: null }, one, other]);
  });
});

describe("sending", () => {
  it("sends one at a time, oldest first, with the key in a header and a low priority", async () => {
    const o = outbox([{ status: 201, after: 300 }]);
    for (let i = 0; i < 3; i++) void o.box.add(picture(i));
    await o.settle(200);
    expect(o.turns()).toEqual([0]);
    await o.settle(1000);
    expect(o.turns()).toEqual([0, 1, 2]);
    expect(o.most()).toBe(1);
    expect(o.asked[0]).toMatchObject({ key: "Bearer k1", priority: "low" });
    // How old it is at the moment it goes.
    expect(o.asked[2]!.age).toBe(600);
    expect(o.box.current()).toMatchObject({ sent: 3, waiting: 0, trouble: null });
    expect(o.kept.size).toBe(0);
  });

  it("starts nothing while a dart waits to be sent", async () => {
    const o = outbox();
    o.box.scoring({ dartsWait: true, playing: true });
    await o.box.add(picture(0));
    await o.settle(60_000);
    expect(o.asked).toEqual([]);
    expect(o.box.current()).toMatchObject({ waiting: 1, trouble: null });
    o.box.scoring(playing);
    await o.settle(100);
    expect(o.turns()).toEqual([0]);
  });

  it("stores new ones while one is being sent, so that a page that closes loses none", async () => {
    const o = outbox([{ status: 201, after: 20_000 }]);
    await o.box.add(picture(0));
    await o.settle(100);
    await o.box.add(picture(1));
    expect(o.kept.size).toBe(2);
    o.box.stop();
    await o.settle(20_000);
    expect(o.kept.size).toBe(2);
  });

  it("waits until the game is over when the Wi-Fi is slow, and that isn't trouble", async () => {
    const o = outbox([{ status: 201, after: 4500 }, 201]);
    o.box.scoring(playing);
    for (let i = 0; i < 3; i++) await o.box.add(picture(i));
    await o.settle(120_000);
    expect(o.turns()).toEqual([0]);
    expect(o.box.current()).toMatchObject({ sent: 1, waiting: 2, trouble: null });
    o.box.scoring({ dartsWait: false, playing: false });
    await o.settle(1000);
    expect(o.turns()).toEqual([0, 1, 2]);
  });

  it("keeps trying without a connection, ever less often, and says since when", async () => {
    const o = outbox(["offline", 500, "offline", "offline", "offline", "offline", 201]);
    const start = Date.now();
    await o.box.add(picture(0));
    await o.settle(4000);
    expect(o.box.current()).toMatchObject({ trouble: "failing", failingSince: start, waiting: 1 });
    await o.settle(5000 + 10_000 + 20_000 + 40_000);
    expect(o.asked).toHaveLength(5);
    // At most a minute apart.
    await o.settle(121_000);
    expect(o.box.current()).toMatchObject({ trouble: null, failingSince: null, sent: 1, waiting: 0 });
  });

  it("gives up on one that never gets an answer", async () => {
    const o = outbox([{ status: 201, after: 10 ** 9 }, 201]);
    await o.box.add(picture(0));
    await o.settle(29_000);
    expect(o.box.current().trouble).toBeNull();
    await o.settle(10_000);
    expect(o.box.current()).toMatchObject({ sent: 1, trouble: null });
  });

  it("also gives up on an answer that never ends", async () => {
    const o = outbox([{ status: 201, never: true }, 201]);
    await o.box.add(picture(0));
    await o.settle(40_000);
    expect(o.asked).toHaveLength(2);
    expect(o.box.current()).toMatchObject({ sent: 1, waiting: 0, trouble: null });
  });

  it("breaks off a picture when a dart comes, and sends it again after that", async () => {
    const o = outbox([{ status: 201, after: 2000 }, { status: 201, after: 5000 }, 201]);
    o.box.scoring(playing);
    await o.box.add(picture(0));
    await o.settle(1000);
    o.box.scoring({ dartsWait: true, playing: true });
    await o.settle(10_000);
    // Not a failure, and nothing starts while the dart waits.
    expect(o.turns()).toEqual([0]);
    expect(o.box.current()).toMatchObject({ waiting: 1, trouble: null, failingSince: null });
    o.box.scoring(playing);
    await o.settle(4500);
    // Broken off again after more than four seconds: slow Wi-Fi, so it waits until the game is over.
    o.box.scoring({ dartsWait: true, playing: true });
    await o.settle(10);
    o.box.scoring(playing);
    await o.settle(60_000);
    expect(o.turns()).toEqual([0, 0]);
    o.box.scoring({ dartsWait: false, playing: false });
    await o.settle(100);
    expect(o.box.current()).toMatchObject({ sent: 1, waiting: 0, trouble: null });
  });

  it("throws away what the server will never take, and goes on with the next", async () => {
    const o = outbox([410, 400, 413, 201]);
    for (let i = 0; i < 4; i++) void o.box.add(picture(i));
    await o.settle(100);
    expect(o.turns()).toEqual([0, 1, 2, 3]);
    expect(o.box.current()).toMatchObject({ sent: 1, waiting: 0, trouble: null });
  });

  it("doesn't send what is more than two days old", async () => {
    const o = outbox();
    o.box.scoring({ dartsWait: true, playing: true });
    await o.box.add(picture(0));
    await o.settle(49 * 3_600_000);
    // Gone at once, not only when it is its turn.
    await o.box.add(picture(1));
    await o.settle(100);
    expect([...o.kept.values()].map((k) => nthOf(k.item))).toEqual([1]);
    o.box.scoring(playing);
    await o.settle(100);
    expect(o.turns()).toEqual([1]);
  });
});

describe("after a delete", () => {
  it("throws away all that waits from before it, and sends what is made from then on", async () => {
    const heard: number[] = [];
    const o = outbox([{ status: 410, deletes: 2 }, 201], { onDeletes: (n) => heard.push(n) });
    o.box.scoring({ dartsWait: true, playing: true });
    for (let i = 0; i < 4; i++) await o.box.add(picture(i, i === 3 ? "person" : "dart"));
    o.box.scoring(playing);
    await o.settle(100);
    // Only the first was sent. The others are gone from the phone, not refused one by one.
    expect(o.turns()).toEqual([0]);
    expect(o.kept.size).toBe(0);
    expect(o.box.current()).toMatchObject({ sent: 0, waiting: 0, trouble: null });
    expect([o.box.deletes(), heard]).toEqual([2, [2]]);
    // One that was still being made then is from before it too.
    await o.box.add(picture(8, "dart", 1000, 0));
    await o.box.add(picture(9, "dart", 1000, o.box.deletes()));
    await o.settle(100);
    expect(o.turns()).toEqual([0, 9]);
    expect(o.box.current().sent).toBe(1);
  });

  it("hears of it with any answer, and also throws away what a page from before a reload left", async () => {
    const o = outbox([{ status: 201, deletes: 1 }]);
    o.box.scoring({ dartsWait: true, playing: true });
    for (let i = 0; i < 3; i++) await o.box.add(picture(i));
    o.box.scoring(playing);
    await o.settle(100);
    expect(o.turns()).toEqual([0]);
    expect(o.kept.size).toBe(0);

    const later = memory();
    // Another number, also a higher one, is from another key.
    for (const [i, deletes] of [3, 4, 9].entries())
      await later.shelf.add(picture(i, "dart", 1000, deletes), {
        ...{ size: 1000, person: false, log: false, at: Date.now(), deletes },
      });
    const again = outbox([{ status: 201, deletes: 4 }], { shelf: later.shelf, deletes: 4 });
    await again.settle(100);
    expect(again.turns()).toEqual([1]);
    expect(later.kept.size).toBe(0);
  });
});

describe("when it can't go on", () => {
  it("stops when the server has no room, takes nothing more, and goes on when asked", async () => {
    const o = outbox([507, 201]);
    await o.box.add(picture(0));
    await o.settle(3_600_000);
    expect(o.asked).toHaveLength(1);
    expect(o.box.current()).toMatchObject({ trouble: "no-room", waiting: 1 });
    expect(o.box.takes()).toBe(false);
    await o.box.add(picture(1));
    expect(o.box.current().waiting).toBe(1);
    o.box.tryAgain();
    await o.settle(100);
    expect(o.box.current()).toMatchObject({ trouble: null, sent: 1, waiting: 0 });
    expect(o.box.takes()).toBe(true);
  });

  it("stops for good when the phone was removed", async () => {
    const o = outbox([401]);
    o.box.scoring({ dartsWait: true, playing: true });
    for (let i = 0; i < 3; i++) await o.box.add(picture(i));
    o.box.scoring(playing);
    await o.settle(100);
    o.box.tryAgain();
    await o.settle(3_600_000);
    expect(o.asked).toHaveLength(1);
    // What waited is gone from the phone: with another key it isn't welcome either.
    expect(o.box.current()).toMatchObject({ trouble: "removed", waiting: 0 });
    expect(o.kept.size).toBe(0);
    const without = outbox([201], { key: () => null });
    await without.box.add(picture(0));
    await without.settle(100);
    expect(without.asked).toEqual([]);
    expect(without.kept.size).toBe(0);
    expect(without.box.current().trouble).toBe("removed");
  });

  it("keeps everything when something in front of Knurl answers, and tries again", async () => {
    const proxy = [404, 401, 502, 410, 413, 507].map((status) => ({ status, text: "404 page not found" }));
    const o = outbox([...proxy, 201]);
    o.box.scoring({ dartsWait: true, playing: true });
    for (let i = 0; i < 2; i++) await o.box.add(picture(i));
    o.box.scoring(playing);
    await o.settle(100);
    expect(o.box.current()).toMatchObject({ waiting: 2, trouble: "failing" });
    await o.settle(10 * 60_000);
    expect(o.box.current()).toMatchObject({ sent: 2, waiting: 0, trouble: null });
    // The same number from Knurl itself is clear.
    const knurl = outbox([404]);
    await knurl.box.add(picture(0));
    await knurl.settle(100);
    expect(knurl.box.current()).toMatchObject({ waiting: 0, trouble: "removed" });
  });

  it("waits a minute when there were too many at once, and until tomorrow when it was enough for today", async () => {
    const o = outbox([{ status: 429, retry: 40 }, { status: 429, retry: 7200 }, 201]);
    await o.box.add(picture(0));
    await o.settle(39_000);
    expect(o.asked).toHaveLength(1);
    expect(o.box.current().trouble).toBeNull();
    await o.settle(2000);
    expect(o.box.current().trouble).toBe("enough");
    expect(o.box.takes()).toBe(false);
    await o.settle(7_200_000);
    expect(o.box.current()).toMatchObject({ trouble: null, sent: 1 });
  });
});

describe("keeping", () => {
  const offline = (maxBytes: number) => {
    const o = outbox(["offline"], { maxBytes });
    o.box.scoring({ dartsWait: true, playing: true });
    return { ...o, turns: () => [...o.kept.values()].map((k) => nthOf(k.item)) };
  };

  it("throws away the oldest ordinary ones first when there is no more room", async () => {
    const o = offline(5000);
    for (const [turn, why] of [
      [0, "person"],
      [1, "dart"],
      [2, "person"],
      [3, "dart"],
      [4, "dart"],
    ] as const)
      await o.box.add(picture(turn, why));
    expect(o.box.current()).toMatchObject({ waiting: 5, thrownAway: false });
    await o.box.add(picture(5));
    expect(o.turns()).toEqual([0, 2, 3, 4, 5]);
    expect(o.box.current()).toMatchObject({ waiting: 5, thrownAway: true });
    for (const turn of [6, 7, 8]) await o.box.add(picture(turn, "person"));
    expect(o.turns()).toEqual([0, 2, 6, 7, 8]);
    // An ordinary one never pushes out one of a person's change; another of those does.
    await o.box.add(picture(9));
    expect(o.turns()).toEqual([0, 2, 6, 7, 8]);
    await o.box.add(picture(10, "person"));
    expect(o.turns()).toEqual([2, 6, 7, 8, 10]);
  });

  it("sends what is left over from before a reload", async () => {
    const o = outbox();
    o.box.scoring({ dartsWait: true, playing: true });
    await o.box.add(picture(0));
    o.box.stop();
    const again = outbox([201], { shelf: o.shelf });
    await again.settle(100);
    expect(again.turns()).toEqual([0]);
    expect(o.kept.size).toBe(0);
  });

  it("deletes what waits when it is turned off, also what is being sent and what comes after", async () => {
    const o = outbox([{ status: 201, after: 2000 }]);
    for (let i = 0; i < 3; i++) void o.box.add(picture(i));
    await o.settle(500);
    const off = o.box.turnOff();
    void o.box.add(picture(9));
    await off;
    await o.settle(10_000);
    expect(o.kept.size).toBe(0);
    expect(o.asked).toHaveLength(1);
    expect(o.box.current()).toMatchObject({ waiting: 0 });
  });

  it("doesn't send the same one for ever when the phone's storage fails", async () => {
    const { shelf } = memory();
    const o = outbox([201], { shelf: { ...shelf, remove: () => Promise.reject(new Error("no")) } });
    await o.box.add(picture(0));
    await o.box.add(picture(1));
    await o.settle(60_000);
    expect(o.turns()).toEqual([0, 1]);
  });

  it("goes on when this phone can't store one", async () => {
    const { shelf } = memory();
    let full = true;
    const o = outbox([201], {
      shelf: { ...shelf, add: (...a) => (full ? Promise.reject(new Error("QuotaExceeded")) : shelf.add(...a)) },
    });
    await o.box.add(picture(0));
    full = false;
    await o.box.add(picture(1));
    await o.settle(100);
    expect(o.turns()).toEqual([1]);
  });
});

describe("the camera log", () => {
  it("goes in turn with the pictures, and says up to when the server has it", async () => {
    const o = outbox([{ status: 201, after: 100 }]);
    await o.box.add(picture(0));
    await o.box.add(part(1));
    await o.box.add(part(2));
    await o.box.add(picture(3));
    expect(o.box.current()).toMatchObject({ waiting: 2, logsWaiting: 2, logUntil: null });
    const made = Date.now();
    await o.settle(1000);
    expect(o.turns()).toEqual([0, "log 1", "log 2", 3]);
    expect(o.box.current()).toMatchObject({ sent: 2, waiting: 0, logsWaiting: 0, logUntil: made });
  });

  it("goes before a picture of a change by a person when there is no more room, and after an ordinary one", async () => {
    const o = outbox(["offline"], { maxBytes: 4000 });
    o.box.scoring({ dartsWait: true, playing: true });
    const kept = () => [...o.kept.values()].map((k) => nthOf(k.item));
    await o.box.add(part(0));
    await o.box.add(picture(1));
    await o.box.add(picture(2, "person"));
    await o.box.add(part(3));
    await o.box.add(part(4));
    expect(kept()).toEqual(["log 0", 2, "log 3", "log 4"]);
    // An ordinary picture never pushes out a part of the log, and a newer part pushes out the oldest.
    await o.box.add(picture(5));
    expect(kept()).toEqual(["log 0", 2, "log 3", "log 4"]);
    await o.box.add(part(6));
    expect(kept()).toEqual([2, "log 3", "log 4", "log 6"]);
    for (const turn of [7, 8, 9]) await o.box.add(picture(turn, "person"));
    expect(kept()).toEqual([2, 7, 8, 9]);
    await o.box.add(part(10));
    expect(kept()).toEqual([2, 7, 8, 9]);
    expect(o.box.current()).toMatchObject({ waiting: 4, logsWaiting: 0, thrownAway: true });
  });

  it("isn't there any more after a delete, neither what waits nor what was sent", async () => {
    const o = outbox([201, { status: 410, deletes: 2 }]);
    await o.box.add(part(0));
    await o.settle(100);
    expect(o.box.current().logUntil).not.toBeNull();
    o.box.scoring({ dartsWait: true, playing: true });
    for (let i = 1; i < 4; i++) await o.box.add(part(i));
    o.box.scoring(playing);
    await o.settle(100);
    expect(o.turns()).toEqual(["log 0", "log 1"]);
    expect(o.kept.size).toBe(0);
    expect(o.box.current()).toMatchObject({ logUntil: null, logsWaiting: 0, trouble: null });
  });

  it("is thrown away when the server says that it is enough of a game, and the pictures go on", async () => {
    const o = outbox([413, 201]);
    await o.box.add(part(0));
    await o.box.add(picture(1));
    await o.settle(100);
    expect(o.box.current()).toMatchObject({ sent: 1, waiting: 0, logsWaiting: 0, logUntil: null, trouble: null });
  });
});
