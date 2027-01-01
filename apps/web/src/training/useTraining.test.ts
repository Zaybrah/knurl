import type { ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { picturesText } from "../components/Bars";
import { picturesSign } from "../components/CameraSigns";
import { whereLogGoes } from "../components/CameraLogPanel";
import { deleteQuestion, logText, progressText } from "../components/TrainingPanel";
import { Outbox, type OutboxState, type Shelf } from "./outbox";
import { answered, asked as asked_, mayAsk, savedKey, saveKey, turnedOff } from "./phone";
import type { TrainingSession } from "./trainingSession";
import { isSaving, isStarting, Training } from "./useTraining";

let answers: Record<string, () => Response | Promise<Response>>;
let asked: string[];
let bodies: unknown[];
/** What the server says about this phone, unless something else is given. */
const phone = (more: object = {}) =>
  Response.json({ pictures: 212, deletes: 5, storage: "ok", lastLog: null, link: false, allows: true, ...more });
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  asked = [];
  bodies = [];
  answers = {
    "GET /phone": () => phone(),
    "PATCH /phone": () => new Response(null, { status: 204 }),
    "DELETE /phone/pictures": () => {
      answers["GET /phone"] = () => phone({ pictures: 0, deletes: 6 });
      return Response.json({ deleted: 212, deletes: 6 });
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const what = `${init.method} ${url.replace("/api/training", "")}`;
    asked.push(what);
    bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined);
    return answers[what]!();
  });
  saveKey({ id: 1, key: "k1", saving: true, deletes: 5 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const quiet: OutboxState = {
  ...{ sent: 0, waiting: 0, logsWaiting: 0, logUntil: null, thrownAway: false, trouble: null, failingSince: null },
};

const welcome = (clientId = "me") =>
  ({ type: "welcome", protocol: 4, room: "ROOM22", clientId, role: "camera" }) as ServerMessage;
/** What the server says to everyone in the room: also whether this phone saves pictures. */
const members = (pictures: boolean, clientId = "me") =>
  ({
    type: "members",
    members: [{ clientId, role: "camera", camera: { status: "watching", ...(pictures && { pictures }) } }],
  }) as ServerMessage;

function start({
  load = () => Promise.resolve(),
  empty = () => Promise.resolve(),
  told = true,
}: { load?: () => Promise<void>; empty?: () => Promise<void>; told?: boolean } = {}) {
  const said: string[] = [];
  const failures: unknown[] = [];
  const allowed: boolean[] = [];
  /** Whether it may follow the darts, while nothing may be made. */
  const follows: boolean[] = [];
  /** Whether the log may be made. */
  const logs: boolean[] = [];
  let logging!: (on: boolean) => void;
  let made = 0;
  const outboxes: { state: OutboxState; set: (next: Partial<OutboxState>) => void }[] = [];
  const session = (_room: string, says: (on: boolean) => void) => {
    made++;
    logging = says;
    const listeners = new Set<() => void>();
    const mine = {
      state: quiet,
      set: (next: Partial<OutboxState>) => {
        mine.state = { ...mine.state, ...next };
        listeners.forEach((l) => l());
      },
    };
    outboxes.push(mine);
    const say = (name: string) => () => void said.push(name);
    return {
      camera: {
        look: say("look"),
        event: say("event"),
        received: say("received"),
        release: say("release"),
        discard: say("discard"),
        allow: (a: boolean, f = false) => void (allowed.push(a), follows.push(!a && f)),
      },
      log: {
        lostPage: say("log lost"),
        frame: say("log frame"),
        received: ({ type, seq }: { type: string; seq?: number }) =>
          void said.push(`log ${type}${seq === undefined ? "" : ` ${seq}`}`),
        end: say("log end"),
        store: say("log store"),
        discard: say("log discard"),
        allow: (a: boolean) => void logs.push(a),
      },
      outbox: {
        ...{
          start: say("start"),
          stop: say("stop"),
          tryAgain: say("tryAgain"),
          heard: (n: number) => void said.push(`heard ${n}`),
        },
        scoring: (s: { dartsWait: boolean }) => void said.push(`scoring ${s.dartsWait}`),
        current: () => mine.state,
        subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
        full: () => mine.set({ trouble: "no-room" }),
        out: () => Promise.resolve(mine.set({ trouble: "removed", waiting: 0 })),
        clear: () => Promise.resolve(mine.set({ waiting: 0 })),
        turnOff: () => (said.push("turnOff"), Promise.resolve()),
      },
    } as unknown as TrainingSession;
  };
  const training = new Training(
    "ROOM22",
    async () => {
      await load();
      return { trainingSession: session };
    },
    (e) => failures.push(e),
    () => (said.push("empty"), empty()),
  );
  training.received(welcome());
  training.received(members(told));
  training.control("shown");
  return {
    training,
    said,
    failures,
    allowed,
    follows,
    logs,
    logging: () => logging,
    made: () => made,
    outbox: () => outboxes.at(-1)!,
  };
}

describe("the switch", () => {
  it("is as it was left, and loads nothing while it is off", async () => {
    saveKey({ ...savedKey()!, saving: false });
    const t = start();
    await t.training.start();
    expect(t.made()).toBe(0);
    expect(t.training.current()).toMatchObject({ saving: false, sent: 212, waiting: 0 });
    expect(isSaving(t.training.current())).toBe(false);
    t.training.event({ type: "takeout" });
    await t.training.turn(true);
    expect(t.made()).toBe(1);
    expect(savedKey()).toMatchObject({ saving: true, key: "k1" });
    t.training.event({ type: "takeout" });
    expect(t.said.filter((x) => x === "event")).toHaveLength(1);
  });

  it("throws away what waits and what is being made when it goes off, before it can go on again", async () => {
    const t = start();
    await t.training.start();
    t.outbox().set({ sent: 3, waiting: 4 });
    expect(t.training.current()).toMatchObject({ sent: 215, waiting: 4 });
    await t.training.turn(false);
    expect(t.said.slice(-4)).toEqual(["discard", "log discard", "turnOff", "empty"]);
    expect(t.training.current()).toMatchObject({ saving: false, sent: 215, waiting: 0 });
    expect(savedKey()!.saving).toBe(false);
    await t.training.turn(true);
    expect(t.made()).toBe(2);
    expect(t.training.current().sent).toBe(215);
  });

  it("knows that a dart goes first as soon as its code has come, and doesn't start on a page that was closed", async () => {
    let arrive!: () => void;
    const t = start({ load: () => new Promise((resolve) => (arrive = resolve)) });
    const started = t.training.start();
    t.training.scores({ dartsWait: true, playing: true });
    await vi.waitFor(() => expect(arrive).toBeDefined());
    arrive();
    await started;
    expect(t.said).toContain("scoring true");
    expect(t.said.indexOf("scoring true")).toBeLessThan(t.said.indexOf("start"));

    const closed = start({ load: () => new Promise((resolve) => (arrive = resolve)) });
    const going = closed.training.start();
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(1));
    closed.training.stop();
    arrive();
    await going;
    expect(closed.made()).toBe(0);
  });

  it("follows what another tab does: off, on, another key, and turned off altogether", async () => {
    const t = start();
    await t.training.start();
    const about = () => t.training.current();
    // Something else about it, such as its number.
    saveKey({ ...savedKey()!, deletes: 9 });
    await t.training.changed();
    expect(t.said).not.toContain("turnOff");
    saveKey({ ...savedKey()!, saving: false });
    await t.training.changed();
    expect(t.said.slice(-4)).toEqual(["discard", "log discard", "turnOff", "empty"]);
    expect(about()).toMatchObject({ saving: false, known: true });
    t.training.event({ type: "takeout" });
    expect(t.said).not.toContain("event");
    saveKey({ ...savedKey()!, saving: true });
    await t.training.changed();
    expect([t.made(), about().saving]).toEqual([2, true]);
    // Another key: what waited is from the old one.
    saveKey({ id: 2, key: "k2", saving: true });
    await t.training.changed();
    expect(t.said.filter((x) => x === "turnOff")).toHaveLength(2);
    expect(t.made()).toBe(3);
    // And so is how many the server had, also when it can't be asked now.
    await t.training.turn(false);
    answers["GET /phone"] = () => Promise.reject(new TypeError("offline"));
    saveKey({ id: 3, key: "k3", saving: true });
    await t.training.changed();
    expect(about()).toMatchObject({ saving: true, sent: null });
    // The old key was removed; the new one works.
    answers["GET /phone"] = () => Response.json({ error: "This phone may not send pictures" }, { status: 401 });
    await t.training.count().catch(() => undefined);
    expect(about().trouble).toBe("removed");
    answers["GET /phone"] = () => phone({ pictures: 7, deletes: 5 });
    saveKey({ id: 4, key: "k4", saving: true, link: true });
    await t.training.changed();
    expect(about()).toMatchObject({ saving: true, sent: 7, trouble: null, link: true });
    saveKey(null);
    await t.training.changed();
    expect(t.said.filter((x) => x === "turnOff")).toHaveLength(5);
    expect(about()).toMatchObject({ known: false, saving: false, sent: null });
    expect(isSaving(about())).toBe(false);
  });

  it("makes pictures only in the room, and only while the switch is on the page", async () => {
    const t = start();
    await t.training.start();
    expect(t.allowed).toEqual([true]);
    t.training.received(members(false));
    t.training.received(members(true));
    expect(t.allowed).toEqual([true, false, true]);
    // The TV isn't told either.
    expect(isSaving(t.training.current())).toBe(true);
    for (const control of ["failed", "gone"] as const) {
      t.training.control(control);
      expect(t.allowed.at(-1)).toBe(false);
      expect(isSaving(t.training.current())).toBe(false);
      t.training.control("shown");
      t.training.received(members(false));
      t.training.received(members(true));
      expect([t.allowed.at(-1), isSaving(t.training.current())]).toEqual([true, true]);
    }
    // Before its code has come.
    const early = start({ told: false });
    await early.training.start();
    expect(early.allowed).toEqual([false]);
  });

  it("doesn't say that it saves when its code couldn't be loaded", async () => {
    const t = start({ load: () => Promise.reject(new Error("no")) });
    await t.training.start();
    expect(t.failures).toHaveLength(1);
    expect(t.training.current()).toMatchObject({ saving: true, trouble: "not-loaded" });
    expect(isSaving(t.training.current())).toBe(false);
  });
});

describe("first the room, then a picture", () => {
  const says = ({ training }: ReturnType<typeof start>) => {
    const now = training.current();
    return isSaving(now) ? "saving" : isStarting(now) ? "starting" : "nothing";
  };

  it("doesn't say that it saves while its code is still loading, and makes nothing until the room knows", async () => {
    saveKey({ ...savedKey()!, saving: false });
    let arrive!: () => void;
    const t = start({ told: false, load: () => new Promise((resolve) => (arrive = resolve)) });
    await t.training.start();
    expect(says(t)).toBe("nothing");
    const on = t.training.turn(true);
    await vi.waitFor(() => expect(arrive).toBeDefined());
    expect(says(t)).toBe("starting");
    arrive();
    await on;
    expect([says(t), t.allowed.at(-1)]).toEqual(["saving", false]);
    t.training.received(members(true));
    expect(t.allowed.at(-1)).toBe(true);
  });

  it.each([
    ["its code", { load: () => new Promise<never>(() => undefined) }],
    ["the phone's storage", { empty: () => new Promise<never>(() => undefined) }],
  ])("says after half a minute that it doesn't work, when it still waits for %s", async (_, slow) => {
    vi.useFakeTimers();
    saveKey({ ...savedKey()!, saving: false });
    const t = start({ ...slow, told: false });
    void t.training.start();
    void t.training.turn(true);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(says(t)).toBe("starting");
    await vi.advanceTimersByTimeAsync(1);
    expect([says(t), t.training.current().trouble]).toEqual(["nothing", "not-loaded"]);
    // Off is off, also then. And on again, it has another half minute.
    void t.training.turn(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.training.current()).toMatchObject({ saving: false, trouble: null });
    void t.training.turn(true);
    await vi.advanceTimersByTimeAsync(20_000);
    void t.training.turn(false);
    void t.training.turn(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(says(t)).toBe("starting");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.training.current().trouble).toBe("not-loaded");
  });

  it("goes on when its code comes after all", async () => {
    vi.useFakeTimers();
    let arrive!: () => void;
    const t = start({ told: false, load: () => new Promise((resolve) => (arrive = resolve)) });
    t.training.connection("open");
    const started = t.training.start();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.training.current().trouble).toBe("not-loaded");
    arrive();
    await started;
    expect([says(t), t.training.current().trouble]).toEqual(["saving", null]);
    // The half minute doesn't end later either.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(says(t)).toBe("saving");
  });

  it.each([
    ["nobody was told yet", false],
    ["everyone was told", true],
  ])("loads its code first when it is on again, also when %s", async (_, told) => {
    const waits: (() => void)[] = [];
    let slow = false;
    const t = start({ told, load: () => (slow ? new Promise((resolve) => waits.push(resolve)) : Promise.resolve()) });
    await t.training.start();
    await t.training.turn(false);
    t.training.received(members(false));
    slow = true;
    const on = t.training.turn(true);
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    expect(says(t)).toBe("starting");
    waits[0]!();
    await on;
    expect([says(t), t.allowed.at(-1)]).toEqual(["saving", false]);
  });

  it("is on again only when the room knows that it was off", async () => {
    const t = start();
    await t.training.start();
    await t.training.turn(false);
    await t.training.turn(true);
    expect([says(t), t.allowed.at(-1)]).toEqual(["starting", false]);
    // Something else changed in the room, and this was sent before the server heard that it was off.
    t.training.received(members(true));
    expect([says(t), t.allowed.at(-1)]).toEqual(["starting", false]);
    t.training.received(members(false));
    expect([says(t), t.allowed.at(-1)]).toEqual(["saving", false]);
    t.training.received(members(true));
    expect([says(t), t.allowed.at(-1)]).toEqual(["saving", true]);

    // The same when it stopped by itself.
    t.outbox().set({ trouble: "no-room" });
    expect([says(t), t.allowed.at(-1)]).toEqual(["nothing", false]);
    t.outbox().set({ trouble: null });
    expect([says(t), t.allowed.at(-1)]).toEqual(["starting", false]);
    t.training.received(members(false));
    t.training.received(members(true));
    expect([says(t), t.allowed.at(-1)]).toEqual(["saving", true]);
  });

  it("starts again with nobody told after a reload, and after a lost connection", async () => {
    const reloaded = start({ told: false });
    await reloaded.training.start();
    expect([says(reloaded), reloaded.allowed.at(-1)]).toEqual(["saving", false]);

    const t = start();
    await t.training.start();
    t.training.connection("reconnecting");
    expect([t.training.current().paused, t.allowed.at(-1)]).toEqual([true, false]);
    t.training.received(welcome("again"));
    t.training.connection("open");
    expect([t.training.current().paused, t.allowed.at(-1)]).toEqual([false, false]);
    // The server can still have the old connection, too.
    t.training.received(members(true, "me"));
    expect(t.allowed.at(-1)).toBe(false);
    t.training.received(members(false, "again"));
    expect(t.allowed.at(-1)).toBe(false);
    t.training.received(members(true, "again"));
    expect(t.allowed.at(-1)).toBe(true);
    // Also when the new one is there before the page has noticed that the old one was lost.
    t.training.received(welcome("third"));
    expect(t.allowed.at(-1)).toBe(false);
  });

  it("follows the darts until everyone is told, but only while it hears of everything in the game", async () => {
    const t = start({ told: false });
    await t.training.start();
    const last = () => [t.allowed.at(-1), t.follows.at(-1)];
    expect(last()).toEqual([false, false]);
    t.training.connection("open");
    expect(last()).toEqual([false, true]);
    t.training.received(members(true));
    expect(last()).toEqual([true, false]);

    t.training.connection("reconnecting");
    expect(last()).toEqual([false, false]);
    t.training.received(welcome("again"));
    expect(last()).toEqual([false, false]);
    t.training.connection("open");
    expect(last()).toEqual([false, true]);
    // Also when the connection goes before anyone was told.
    t.training.connection("reconnecting");
    expect(last()).toEqual([false, false]);
    t.training.connection("open");

    t.training.woke();
    expect(last()).toEqual([false, false]);
    t.training.received({ type: "pong" });
    expect(last()).toEqual([false, true]);
    t.training.control("gone");
    expect(last()).toEqual([false, false]);
    t.training.control("shown");
    // Another connection, before the page has noticed that the old one was lost: it begins again.
    for (const told of [false, true]) {
      t.training.received(members(told, "again"));
      t.training.received(welcome("again"));
      expect(t.follows.slice(-2)).toEqual([false, true]);
      expect(t.allowed.slice(-2)).toEqual([false, false]);
    }
    await t.training.turn(false);
    expect(last()).toEqual([false, false]);
  });

  it("waits for the server's answer when the page is back in view", async () => {
    const t = start();
    await t.training.start();
    t.training.woke();
    expect(t.allowed.at(-1)).toBe(false);
    // This can have been on its way since before.
    t.training.received(members(true));
    expect(t.allowed.at(-1)).toBe(false);
    t.training.received({ type: "pong" });
    expect(t.allowed.at(-1)).toBe(true);
    // Or the connection turns out to be gone.
    t.training.woke();
    t.training.connection("reconnecting");
    t.training.received(welcome("again"));
    t.training.connection("open");
    expect(t.allowed.at(-1)).toBe(false);
    t.training.received(members(true, "again"));
    expect(t.allowed.at(-1)).toBe(true);
  });
});

describe("what waited when it was turned off", () => {
  /** Two pages after each other on one phone, with what the first one left behind. */
  function phone() {
    const kept = new Set([1, 2]);
    const at = { closed: false, broken: false, load: () => Promise.resolve(), remove: () => Promise.resolve() };
    const never = () => new Promise<never>(() => undefined);
    const label = (id: number) => ({ id, size: 1, person: false, log: false, at: Date.now(), deletes: 5 });
    const info = {
      ...{ room: "ROOM22", game: "g1", turn: 1, why: "dart" as const, board: null, tips: [], moved: false, deletes: 5 },
      ...{ model: "m", app: "a" },
    };
    const shelf: Shelf = {
      add: never,
      list: () => Promise.resolve([...kept].map(label)),
      read: (id) => Promise.resolve(kept.has(id) ? { info, at: Date.now(), jpeg: new ArrayBuffer(1) } : undefined),
      remove: (ids) => (at.closed ? never() : at.remove().then(() => ids.forEach((id) => kept.delete(id)))),
    };
    const failures: unknown[] = [];
    const page = () => {
      const training = new Training(
        "ROOM22",
        () =>
          at.load().then(() => ({
            trainingSession: () =>
              ({
                camera: { allow: () => undefined, discard: () => undefined, release: () => undefined },
                log: { allow: () => undefined, discard: () => undefined, end: () => undefined },
                outbox: new Outbox({ shelf, key: () => "k1", deletes: 5 }),
              }) as unknown as TrainingSession,
          })),
        (e) => failures.push(e),
        () => (at.broken ? Promise.reject(new Error("no storage")) : (kept.clear(), Promise.resolve())),
      );
      training.received(welcome());
      training.received(members(true));
      training.control("shown");
      return training;
    };
    const posted = () => asked.filter((x) => x === "POST /pictures").length;
    return { kept, at, failures, page, posted };
  }

  /** The first page turns it off, and closes before anything was deleted. */
  async function leftBehind() {
    const p = phone();
    answers["POST /pictures"] = () => Promise.reject(new TypeError("offline"));
    const first = p.page();
    await first.start();
    await vi.waitFor(() => expect(first.current().waiting).toBe(2));
    p.at.closed = true;
    void first.turn(false);
    expect(first.current().saving).toBe(false);
    first.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect([savedKey()!.saving, p.kept.size]).toEqual([false, 2]);
    p.at.closed = false;
    asked = [];
    answers["POST /pictures"] = () => Response.json({ deletes: 5 }, { status: 201 });
    return p;
  }

  it("goes when the next page opens, also when the one before closed too soon", async () => {
    const p = await leftBehind();
    const next = p.page();
    await next.start();
    await vi.waitFor(() => expect(p.kept.size).toBe(0));
    await next.turn(true);
    expect(next.current()).toMatchObject({ saving: true, waiting: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(p.posted()).toBe(0);
  });

  it("goes before it can be on again, and it stays off for as long as that fails", async () => {
    const p = await leftBehind();
    p.at.broken = true;
    const next = p.page();
    await next.start();
    await next.turn(true);
    expect(next.current()).toMatchObject({ saving: true, trouble: "not-loaded" });
    expect(isSaving(next.current())).toBe(false);
    // Also after a reload: the next page must not find it on, with the old ones still there.
    expect([savedKey()!.saving, p.kept.size, p.posted()]).toEqual([false, 2, 0]);
    expect(p.failures.length).toBeGreaterThan(0);
    p.at.broken = false;
    await next.turn(false);
    await next.turn(true);
    expect(next.current()).toMatchObject({ saving: true, waiting: 0, trouble: null });
    expect([savedKey()!.saving, p.kept.size]).toEqual([true, 0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(p.posted()).toBe(0);
  });

  it.each([
    ["the code for it is still loading", { load: () => new Promise<never>(() => undefined) }],
    ["the code for it couldn't be loaded", { load: () => Promise.reject(new Error("no")) }],
    ["that code can't delete it", { remove: () => Promise.reject(new Error("no")) }],
  ])("goes at once when it is turned off, also when %s", async (_, broken) => {
    const p = phone();
    answers["POST /pictures"] = () => Promise.reject(new TypeError("offline"));
    Object.assign(p.at, broken);
    const page = p.page();
    void page.start();
    await vi.waitFor(() => expect(asked).toContain("GET /phone"));
    await new Promise((r) => setTimeout(r, 20));
    expect(p.kept.size).toBe(2);
    await page.turn(false);
    expect([page.current().saving, p.kept.size]).toEqual([false, 0]);
  });

  it("stays when the page closes while it is on, and is sent the next time", async () => {
    const p = phone();
    answers["POST /pictures"] = () => Promise.reject(new TypeError("offline"));
    const first = p.page();
    await first.start();
    first.stop();
    answers["POST /pictures"] = () => Response.json({ deletes: 5 }, { status: 201 });
    asked = [];
    await p.page().start();
    await vi.waitFor(() => expect(p.kept.size).toBe(0));
    expect(p.posted()).toBe(2);
  });

  it("stays off when someone turns it off again before the old ones are gone", async () => {
    saveKey({ ...savedKey()!, saving: false });
    const gone: (() => void)[] = [];
    const t = start({ empty: () => new Promise((resolve) => gone.push(resolve)) });
    const opened = t.training.start();
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    gone[0]!();
    await opened;
    const on = t.training.turn(true);
    await vi.waitFor(() => expect(gone).toHaveLength(2));
    expect(savedKey()!.saving).toBe(false);
    const off = t.training.turn(false);
    gone[1]!();
    await vi.waitFor(() => expect(gone).toHaveLength(3));
    gone[2]!();
    await Promise.all([on, off]);
    expect([t.made(), savedKey()!.saving, t.training.current().saving]).toEqual([0, false, false]);
  });
});

describe("how it goes", () => {
  it("knows at the start that the server has no room, or that the phone was removed", async () => {
    answers["GET /phone"] = () => phone({ pictures: 9, deletes: 5, storage: "disk-full" });
    const full = start();
    await full.training.start();
    expect(full.training.current()).toMatchObject({ trouble: "no-room", sent: 9 });
    expect(isSaving(full.training.current())).toBe(false);
    // Still full. Then there is room again.
    await full.training.tryAgain();
    expect(full.said).not.toContain("tryAgain");
    answers["GET /phone"] = () => phone({ pictures: 9, deletes: 5 });
    await full.training.tryAgain();
    expect(full.said).toContain("tryAgain");

    // A proxy during an update says something else than Knurl, and that isn't about this phone.
    answers["GET /phone"] = () => new Response("404 page not found", { status: 404 });
    const updating = start();
    await updating.training.start();
    expect(updating.training.current().trouble).toBeNull();
    answers["GET /phone"] = () => Response.json({ error: "This phone may not send pictures" }, { status: 401 });
    const removed = start();
    await removed.training.start();
    expect(removed.training.current().trouble).toBe("removed");
    // Turning it off and on doesn't help.
    await removed.training.turn(false);
    await removed.training.turn(true);
    expect(removed.training.current().trouble).toBe("removed");
  });

  it("asks every minute whether it was removed, and goes on without an answer", async () => {
    vi.useFakeTimers();
    const t = start();
    await t.training.start();
    asked = [];
    answers["GET /phone"] = () => Promise.reject(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(asked).toHaveLength(3);
    expect(isSaving(t.training.current())).toBe(true);
    answers["GET /phone"] = () => Response.json({ error: "This phone may not send pictures" }, { status: 401 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.training.current().trouble).toBe("removed");
    expect(isSaving(t.training.current())).toBe(false);
    // Not while it is off, and not from a page that was closed.
    await t.training.turn(false);
    asked = [];
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(asked).toEqual([]);
    await t.training.turn(true);
    t.training.stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(asked).toEqual([]);
  });

  it("says after five minutes that sending doesn't work, and no longer when it does", async () => {
    const t = start();
    await t.training.start();
    vi.useFakeTimers();
    t.outbox().set({ trouble: "failing", failingSince: Date.now(), waiting: 2 });
    expect(t.training.current().late).toBe(false);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(t.training.current().late).toBe(false);
    vi.advanceTimersByTime(1);
    expect(t.training.current()).toMatchObject({ late: true, trouble: "failing" });
    // It is still saving, so everyone is still told.
    expect(isSaving(t.training.current())).toBe(true);
    t.outbox().set({ trouble: null, failingSince: null });
    expect(t.training.current().late).toBe(false);
  });

  it("hears of a delete that someone did elsewhere", async () => {
    answers["GET /phone"] = () => phone({ pictures: 0, deletes: 8 });
    const t = start();
    await t.training.start();
    expect(savedKey()!.deletes).toBe(8);
  });
});

describe("deleting", () => {
  it("deletes those that wait and those on the server, and remembers the new number", async () => {
    const t = start();
    await t.training.start();
    t.outbox().set({ waiting: 3 });
    expect(await t.training.deleteAll()).toBe("done");
    expect(t.said).toContain("discard");
    expect(t.training.current()).toMatchObject({ sent: 0, waiting: 0, saving: true });
    expect(savedKey()!.deletes).toBe(6);
  });

  it("says when the server still has them, but not when only its answer got lost", async () => {
    const t = start();
    await t.training.start();
    t.outbox().set({ waiting: 3 });
    const real = answers["DELETE /phone/pictures"]!;
    answers["DELETE /phone/pictures"] = () => Promise.reject(new TypeError("offline"));
    expect(await t.training.deleteAll()).toBe("no-answer");
    expect(t.training.current()).toMatchObject({ sent: 212, waiting: 0 });
    answers["DELETE /phone/pictures"] = async () => {
      await real();
      throw new TypeError("the answer got lost");
    };
    expect(await t.training.deleteAll()).toBe("done");
  });
});

describe("the words", () => {
  const state = {
    known: true,
    link: false,
    ...{ visitor: false, asks: false, room: false, ai: null, closedTwice: false },
    logs: null,
    logging: false,
    logsWaiting: 0,
    logUntil: null,
    allows: null,
    saving: true,
    ready: true,
    sent: 1212,
    waiting: 38,
    thrownAway: false,
    trouble: null,
    late: false,
    paused: false,
    control: "shown" as const,
  };
  const said = (s: Parameters<typeof progressText>[0]) => progressText(s).join("");

  it("says how many were sent, and why it stopped", () => {
    expect(progressText(state)).toEqual(["1,212 sent · 38 waiting", ""]);
    expect(said({ ...state, sent: null })).toBe("38 waiting");
    expect(said({ ...state, trouble: "failing" })).toBe(
      "1,212 sent · 38 waiting. Sending doesn't work right now. This phone keeps trying.",
    );
    const paused = { ...state, paused: true };
    expect(said(paused)).toBe(
      "1,212 sent · 38 waiting. Paused: no connection to the room. Pictures go on when it's back.",
    );
    expect(said({ ...paused, trouble: "failing" })).toContain("Paused");
    expect(said({ ...paused, trouble: "no-room" })).toContain("Stopped");
    expect(said({ ...state, thrownAway: true })).toContain("There's no room for more, so some are thrown away.");
    for (const [trouble, text] of [
      ["no-room", "Stopped: the server has no room"],
      ["enough", "Stopped for today"],
      [
        "not-loaded",
        "No pictures are saved: a part of the app couldn't be loaded. Scoring goes on. Reload the page to try again, best between games.",
      ],
    ] as const)
      expect(progressText({ ...state, trouble })).toEqual(["", expect.stringContaining(text)]);
    expect(deleteQuestion(212, false, null)).toBe(
      "Delete all pictures from this phone, also the 212 already sent? This can't be undone. Copies on the owner's computer aren't deleted at once. Copies that others have aren't deleted.",
    );
    expect(deleteQuestion(null, false, null)).toContain("also those already sent?");
  });

  it("says that it is getting ready at once, and on the sign only when that takes long", () => {
    const starting = { ...state, ready: false };
    expect(progressText(starting)).toEqual(["Getting ready. No pictures yet.", ""]);
    expect(said({ ...starting, trouble: "not-loaded" })).toContain("No pictures are saved");
    const sign = (s: Parameters<typeof picturesSign>[0], long = false) => {
      const now = picturesSign(s, long);
      return now && [now.text, now.bad];
    };
    expect([sign(starting), sign(starting, true)]).toEqual([null, ["Pictures starting", false]]);
    expect(sign({ ...starting, paused: true }, true)).toEqual(["Pictures starting", false]);
    expect(sign({ ...starting, trouble: "not-loaded" })).toEqual(["Pictures stopped", true]);
    expect(sign({ ...starting, control: "failed" })).toEqual(["Pictures stopped", true]);
    expect(sign({ ...starting, saving: false }, true)).toBeNull();
    expect(sign(state)).toEqual(["Saving pictures", false]);
    expect(sign({ ...state, paused: true })).toEqual(["Pictures paused", false]);
    expect(sign({ ...state, late: true, trouble: "failing" })).toEqual(["Saving, not sent", true]);
  });

  it("names the log with the pictures once it goes along", () => {
    const both = { ...state, logs: true };
    expect(progressText(both)).toEqual(["Pictures: 1,212 sent · 38 waiting", ""]);
    expect(said({ ...both, sent: null })).toBe("Pictures: 38 waiting");
    expect(said({ ...both, trouble: "no-room" })).toContain("no room for more pictures and logs.");
    expect(deleteQuestion(212, true, "One and Another")).toBe(
      "Delete all pictures and logs from this phone, also what was already sent? This can't be undone. Copies on the owner's computer aren't deleted at once. Copies at One and Another aren't deleted.",
    );
    const now = new Date(2026, 11, 23, 22, 20).getTime();
    expect(logText(both, now)).toBe("Log: nothing sent yet");
    expect(logText({ ...both, logsWaiting: 2 }, now)).toBe("Log: waiting to be sent");
    const until = new Date(2026, 11, 23, 22, 14).getTime();
    expect(logText({ ...both, logsWaiting: 2, logUntil: until }, now)).toBe("Log: sent up to 22:14");
    expect(logText({ ...both, logUntil: until }, now + 86_400_000)).toBe("Log: sent up to 23 December, 22:14");
  });

  it("says where the camera log goes, and only that it is sent when it is", () => {
    expect(whereLogGoes(null)).toBe("here");
    for (const [known, saving, logs, goes] of [
      [true, true, true, "along"],
      [true, false, true, "off"],
      [true, true, false, "here"],
      [true, true, null, "here"],
      [false, true, true, "here"],
    ] as const)
      expect(whereLogGoes({ known, saving, logs }), goes).toBe(goes);
  });

  it("tells the room which cameras save pictures", () => {
    const camera = (pictures?: boolean) => ({
      ...{ clientId: "c", role: "camera" as const, name: "Garage rig" },
      camera: { status: "watching" as const, ...(pictures && { pictures }) },
    });
    const tv = { clientId: "t", role: "scoreboard" as const };
    expect(picturesText([tv, camera()], false)).toBeNull();
    expect(picturesText([tv, camera(true)], false)).toBe("Camera saves pictures");
    expect(picturesText([camera(true), camera(true), tv], false)).toBe("2 cameras save pictures");
    expect(picturesText([camera(true), camera(), tv], false)).toBe("1 of 2 cameras saves pictures");
    expect(picturesText([camera(true), camera(true), camera()], false)).toBe("2 of 3 cameras save pictures");
    // On a test evening no camera scores, whether it saves pictures or not.
    expect(picturesText([tv], true)).toBeNull();
    expect(picturesText([tv, camera(true)], true)).toBe("Camera only saves pictures");
    expect(picturesText([camera(true), camera(), tv], true)).toBe("2 cameras only save pictures");
    expect(picturesText([tv, camera()], true)).toBe("Camera only watches");
    expect(picturesText([camera(), camera()], true)).toBe("2 cameras only watch");
    // A phone on which people tap isn't one that watches, or that could save pictures.
    const idle = { clientId: "idle", role: "camera" } as const;
    expect(picturesText([camera(true), idle], false)).toBe("Camera saves pictures");
    expect(picturesText([camera(true), idle], true)).toBe("Camera only saves pictures");
    expect(picturesText([idle], true)).toBeNull();
  });
});

describe("the camera log", () => {
  it("goes along only after a yes to it: a phone that was on before is asked, and the answer is kept", async () => {
    const t = start();
    await t.training.start();
    expect(t.training.current().logs).toBeNull();
    // Pictures go on meanwhile.
    expect([t.allowed.at(-1), t.logs.at(-1)]).toEqual([true, false]);
    t.training.answerLogs(false);
    expect([t.training.current().logs, savedKey()!.logs, t.logs.at(-1)]).toEqual([false, false, false]);
    t.training.answerLogs(true);
    expect([t.training.current().logs, savedKey()!.logs, t.logs.at(-1)]).toEqual([true, true, true]);
    // It is still that phone, with all the rest.
    expect(savedKey()).toEqual({ id: 1, key: "k1", saving: true, deletes: 5, logs: true });
    const next = start();
    await next.training.start();
    expect([next.training.current().logs, next.logs.at(-1)]).toEqual([true, true]);
  });

  it("isn't made while nobody can turn it off, but doesn't wait until the TV says that there are pictures", async () => {
    saveKey({ ...savedKey()!, logs: true });
    const t = start({ told: false });
    await t.training.start();
    expect([t.allowed.at(-1), t.logs.at(-1)]).toEqual([false, true]);
    for (const control of ["failed", "gone"] as const) {
      t.training.control(control);
      expect(t.logs.at(-1)).toBe(false);
      t.training.control("shown");
      expect(t.logs.at(-1)).toBe(true);
    }
  });

  it("knows the game that went on before its code was loaded, or before it was turned on", async () => {
    const t = start();
    const { log } = t.training;
    const state = (seq: number) => ({ type: "state", seq, game: null }) as const;
    const heard = () => t.said.splice(0).filter((s) => s.startsWith("log state"));
    log.received(state(1));
    log.received(state(2));
    log.received({ type: "pong" });
    await t.training.start();
    expect(heard()).toEqual(["log state 2"]);
    log.received(state(3));
    await t.training.turn(false);
    log.received(state(4));
    expect(heard()).toEqual(["log state 3"]);
    await t.training.turn(true);
    expect(heard()).toEqual(["log state 4"]);
  });

  it("hears once that the last page ended without a goodbye, also before its code was loaded", async () => {
    const lost = { after: 22_800, doing: "looking", looks: 190, ago: 600, soon: 1 } as const;
    const heard = (t: ReturnType<typeof start>) => t.said.filter((s) => s === "log lost").length;
    const early = start();
    early.training.log.lostPage(lost);
    await early.training.start();
    await early.training.turn(false);
    await early.training.turn(true);
    expect(heard(early)).toBe(1);
    const later = start();
    await later.training.start();
    later.training.log.lostPage(lost);
    expect(heard(later)).toBe(1);
  });

  it("knows at which board it is before its code was loaded", async () => {
    const t = start();
    t.training.log.received({ type: "welcome" } as ServerMessage);
    t.training.log.received({ type: "state", seq: 1, game: null });
    await t.training.start();
    // First where it is: without that every turn is one of the other home.
    expect(t.said.filter((s) => /received|^log (welcome|state)/.test(s))).toEqual([
      "log welcome",
      "received",
      "log state 1",
    ]);
  });

  it("follows the answer that someone gives in another tab, and keeps the session", async () => {
    const t = start();
    await t.training.start();
    saveKey({ ...savedKey()!, logs: true });
    await t.training.changed();
    expect([t.training.current().logs, t.logs.at(-1), t.made()]).toEqual([true, true, 1]);
    // Another phone's key says nothing about this answer.
    saveKey({ id: 2, key: "k2", saving: true });
    await t.training.changed();
    expect([t.training.current().logs, t.logs.at(-1)]).toEqual([null, false]);
  });

  it("gets what the camera sees, ends with the camera, and is stored when the page may close", async () => {
    const t = start();
    t.training.log.frame(...([] as unknown as Parameters<typeof t.training.log.frame>));
    await t.training.start();
    expect(t.said).not.toContain("log frame");
    t.training.log.frame(...([] as unknown as Parameters<typeof t.training.log.frame>));
    t.training.log.received({ type: "ack", op: "o" });
    t.training.store();
    t.training.release();
    expect(t.said.filter((x) => x.startsWith("log"))).toEqual(["log frame", "log ack", "log store", "log end"]);
    t.logging()(true);
    expect(t.training.current().logging).toBe(true);
    // Before the outbox stops: the last part is still stored.
    t.said.length = 0;
    t.training.stop();
    expect(t.said.indexOf("log end")).toBeLessThan(t.said.indexOf("stop"));
  });

  it("throws away what was still being collected when it is turned off, and when everything is deleted", async () => {
    const t = start();
    await t.training.start();
    await t.training.deleteAll();
    expect(t.said.filter((x) => x === "log discard")).toHaveLength(1);
    // First that: what it stores in the meantime would come after.
    await t.training.turn(false);
    expect(t.said.slice(-4)).toEqual(["discard", "log discard", "turnOff", "empty"]);
  });

  it("says up to when the server has it, and nothing after a delete", async () => {
    answers["GET /phone"] = () => phone({ lastLog: 5000 });
    const t = start();
    await t.training.start();
    expect(t.training.current().logUntil).toBe(5000);
    t.outbox().set({ logUntil: 9000, logsWaiting: 2 });
    expect(t.training.current()).toMatchObject({ logUntil: 9000, logsWaiting: 2 });
    t.outbox().set({ logUntil: null });
    await t.training.deleteAll();
    expect(t.training.current().logUntil).toBeNull();
  });

  it("doesn't take a phone with only a log on the server for one with nothing", async () => {
    answers["GET /phone"] = () => phone({ pictures: 0, lastLog: 5000 });
    answers["DELETE /phone/pictures"] = () => Promise.reject(new TypeError("offline"));
    const t = start();
    await t.training.start();
    expect(await t.training.deleteAll()).toBe("no-answer");
  });
});

describe("whether it may be trained on", () => {
  it("is only for the user of a phone with a link to say, and stays as it was without an answer", async () => {
    const own = start();
    await own.training.start();
    expect(own.training.current().allows).toBeNull();
    answers["GET /phone"] = () => phone({ link: true, allows: false });
    const t = start();
    await t.training.start();
    expect(t.training.current().allows).toBe(false);
    await t.training.mayTrain(true);
    expect([asked.at(-1), bodies.at(-1)]).toEqual(["PATCH /phone", { allows: true }]);
    expect(t.training.current().allows).toBe(true);
    answers["PATCH /phone"] = () => Promise.reject(new TypeError("offline"));
    await expect(t.training.mayTrain(false)).rejects.toThrow();
    expect(t.training.current().allows).toBe(true);
  });
});

describe("a visitor's phone", () => {
  const asking = (room = true, clientId = "me", ai?: string) =>
    ({ ...welcome(clientId), asksPictures: { room, ...(ai && { ai }) } }) as ServerMessage;
  const TOLD = { text: 2, ai: "One and Another" };
  const VISITOR = "POST /phones/visitor";
  const settle = () => vi.waitFor(() => new Promise((r) => setTimeout(r, 0)));
  beforeEach(() => {
    saveKey({ id: 3, key: "v1", saving: true, logs: true, deletes: 5, visitor: true });
    answers[VISITOR] = () => Response.json({ id: 3, deletes: 7 }, { status: 201 });
  });

  it("asks and sends nothing until it hears that the server still asks visitors", async () => {
    const t = start();
    t.training.control("shown");
    await t.training.start();
    t.training.received(welcome());
    await settle();
    expect(asked).toEqual([]);
    expect(t.made()).toBe(0);
    expect(isSaving(t.training.current())).toBe(false);
    expect(picturesSign(t.training.current(), true)).toBeNull();

    t.training.received(asking());
    await vi.waitFor(() => expect(t.made()).toBe(1));
    // First that it's the camera here: until then the server takes nothing.
    expect(bodies[asked.indexOf(VISITOR)]).toEqual({ key: "v1", room: "ROOM22", clientId: "me" });
    expect(savedKey()!.deletes).toBe(7);
    expect(isSaving(t.training.current())).toBe(true);
    // Another connection to the same room.
    t.training.received(asking(true, "again"));
    await settle();
    expect(asked.filter((a) => a === VISITOR)).toHaveLength(1);

    // The owner turned it off, and the phone's own switch stays as it was.
    t.training.received(welcome());
    await settle();
    expect(t.said).toContain("turnOff");
    expect(t.training.current()).toMatchObject({ saving: true });
    expect(isSaving(t.training.current())).toBe(false);
  });

  it("says in each room what its own yes was to, also when the server names others by now", async () => {
    for (const told of [TOLD, undefined]) {
      saveKey({ id: 3, key: "v1", saving: true, logs: true, deletes: 5, visitor: true, ...(told && { told }) });
      const t = start();
      t.training.control("shown");
      await t.training.start();
      t.training.received(asking(true, "me", "Somebody Else"));
      expect(t.training.current().ai).toBe("Somebody Else");
      await vi.waitFor(() => expect(t.made()).toBe(1));
      expect((bodies[asked.lastIndexOf(VISITOR)] as { told?: object }).told).toEqual(told);
      t.training.stop();
      asked.length = bodies.length = 0;
    }
  });

  it("saves nothing after the page closed twice, and says so without alarm", async () => {
    const t = start();
    t.training.control("shown");
    await t.training.start();
    t.training.closedTwice(true);
    t.training.received(asking());
    await settle();
    expect([t.made(), asked]).toEqual([0, []]);
    expect(picturesSign(t.training.current(), true)).toMatchObject({ text: "Pictures paused", bad: false });
    t.training.closedTwice(false);
    await vi.waitFor(() => expect(isSaving(t.training.current())).toBe(true));
    // The owner's own phone goes on.
    saveKey({ id: 1, key: "k1", saving: true, logs: true, deletes: 5 });
    const own = start();
    own.training.control("shown");
    await own.training.start();
    own.training.closedTwice(true);
    expect(isSaving(own.training.current())).toBe(true);
  });

  it("goes on without a word when it may send no more, and stops when the owner turned it off", async () => {
    const says = async (status: number, seconds?: number) => {
      const headers = seconds ? { "retry-after": String(seconds) } : undefined;
      answers[VISITOR] = () => Response.json({ error: "no" }, { status, ...(headers && { headers }) });
      const t = start();
      t.training.control("shown");
      await t.training.start();
      t.training.received(asking());
      await vi.waitFor(() => expect(asked).toContain(VISITOR));
      await settle();
      asked = [];
      t.training.stop();
      return [t.training.current().trouble, picturesSign(t.training.current(), true)?.bad ?? false];
    };
    expect(await says(507)).toEqual(["no-room", false]);
    expect(await says(429, 86_400)).toEqual(["enough", false]);
    expect(await says(403)).toEqual(["removed", false]);
    // Then there is nothing to say on the camera page: under Camera settings it says what happened.
    const off = { ...start().training.current(), saving: true, control: "shown", asks: true } as const;
    expect(picturesSign({ ...off, trouble: "removed" }, true)).toBeNull();
    expect(picturesSign({ ...off, trouble: "enough" }, true)?.text).toBe("Pictures paused");
    // It isn't in the room yet, or asked too often: later again.
    expect(await says(409)).toEqual([null, false]);
    expect(await says(429, 20)).toEqual([null, false]);
  });

  it("starts in the page that is open after a yes, with what it heard before", async () => {
    saveKey(null);
    answers["POST /phone/again"] = () => Response.json({ asks: true });
    const t = start();
    t.training.control("shown");
    t.training.received(asking());
    t.training.log.received({ type: "state", seq: 4, game: null });
    await settle();
    expect(asked).toEqual([]);
    expect(t.training.current()).toMatchObject({ known: false, asks: true, room: true });
    await t.training.sayYes(TOLD);
    await vi.waitFor(() => expect(isSaving(t.training.current())).toBe(true));
    expect(asked.slice(0, 2)).toEqual(["POST /phone/again", VISITOR]);
    expect(savedKey()).toMatchObject({ id: 3, visitor: true, saving: true, logs: true });
    expect(t.said).toContain("log state 4");
    expect(mayAsk()).toBe(false);
  });

  it("isn't on when the yes didn't arrive, and says when a delete was refused", async () => {
    saveKey(null);
    answers["POST /phone/again"] = () => Response.json({ asks: true });
    answers[VISITOR] = () => Promise.reject(new TypeError("offline"));
    const t = start();
    t.training.received(asking());
    await expect(t.training.sayYes(TOLD)).rejects.toThrow();
    expect([savedKey(), t.training.current().known, t.made()]).toEqual([null, false, 0]);

    saveKey({ id: 3, key: "v1", saving: true, logs: true, deletes: 5, visitor: true });
    const on = start();
    on.training.received(asking());
    answers["DELETE /phone/pictures"] = () => Response.json({ error: "Too many" }, { status: 429 });
    answers["GET /phone"] = () => Response.json({ error: "Too many" }, { status: 429 });
    expect(await on.training.deleteAll()).toBe("too-many");
    expect(on.training.current().trouble).toBeNull();
    expect(savedKey()?.key).toBe("v1");
  });
});

it("asks on three days at most, and never after an answer", () => {
  saveKey(null);
  const on = (day: number, hour = 20) => new Date(2027, 0, day, hour).getTime();
  expect(mayAsk(on(2))).toBe(true);
  for (const day of [2, 5, 9]) {
    asked_(on(day));
    asked_(on(day, 22));
    expect(mayAsk(on(day, 23))).toBe(true);
  }
  expect(mayAsk(on(10))).toBe(false);
  localStorage.removeItem("knurl.askedForPictures");
  expect(mayAsk(on(10))).toBe(true);
  answered();
  asked_(on(11));
  expect(mayAsk(on(12))).toBe(false);
  // Also not a phone that the owner chose once, whatever became of it.
  localStorage.removeItem("knurl.askedForPictures");
  turnedOff({ id: 1, key: "k1", saving: true });
  expect(mayAsk(on(12))).toBe(false);
  localStorage.removeItem("knurl.training.off");
  expect(mayAsk(on(12))).toBe(false);
});
