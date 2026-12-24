import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { picturesText } from "../components/Bars";
import { deleteQuestion, progressText } from "../components/TrainingPanel";
import type { OutboxState } from "./outbox";
import { savedKey, saveKey } from "./phone";
import type { TrainingSession } from "./trainingSession";
import { isSaving, Training } from "./useTraining";

let answers: Record<string, () => Response | Promise<Response>>;
let asked: string[];
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  asked = [];
  answers = {
    "GET /phone": () => Response.json({ pictures: 212, deletes: 5, storage: "ok" }),
    "DELETE /phone/pictures": () => {
      answers["GET /phone"] = () => Response.json({ pictures: 0, deletes: 6, storage: "ok" });
      return Response.json({ deleted: 212, deletes: 6 });
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const what = `${init.method} ${url.replace("/api/training", "")}`;
    asked.push(what);
    return answers[what]!();
  });
  saveKey({ id: 1, key: "k1", saving: true, deletes: 5 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const quiet: OutboxState = { sent: 0, waiting: 0, thrownAway: false, trouble: null, failingSince: null };

function start({ load = () => Promise.resolve() }: { load?: () => Promise<void> } = {}) {
  const said: string[] = [];
  const failures: unknown[] = [];
  const allowed: boolean[] = [];
  let made = 0;
  const outboxes: { state: OutboxState; set: (next: Partial<OutboxState>) => void }[] = [];
  const session = () => {
    made++;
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
        allow: (a: boolean) => void allowed.push(a),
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
  );
  training.inRoom({ told: true, paused: false });
  training.control("shown");
  return { training, said, failures, allowed, made: () => made, outbox: () => outboxes.at(-1)! };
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
    expect(t.said.slice(-2)).toEqual(["discard", "turnOff"]);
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
    expect(t.said.slice(-2)).toEqual(["discard", "turnOff"]);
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
    answers["GET /phone"] = () => Response.json({ pictures: 7, deletes: 5, storage: "ok" });
    saveKey({ id: 4, key: "k4", saving: true });
    await t.training.changed();
    expect(about()).toMatchObject({ saving: true, sent: 7, trouble: null });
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
    t.training.inRoom({ told: false, paused: false });
    t.training.inRoom({ told: true, paused: false });
    expect(t.allowed).toEqual([true, false, true]);
    // The TV isn't told either.
    expect(isSaving(t.training.current())).toBe(true);
    for (const control of ["failed", "gone"] as const) {
      t.training.control(control);
      expect(t.allowed.at(-1)).toBe(false);
      expect(isSaving(t.training.current())).toBe(false);
      t.training.control("shown");
      expect([t.allowed.at(-1), isSaving(t.training.current())]).toEqual([true, true]);
    }
    // Before its code has come.
    const early = start();
    early.training.inRoom({ told: false, paused: false });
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

describe("how it goes", () => {
  it("knows at the start that the server has no room, or that the phone was removed", async () => {
    answers["GET /phone"] = () => Response.json({ pictures: 9, deletes: 5, storage: "disk-full" });
    const full = start();
    await full.training.start();
    expect(full.training.current()).toMatchObject({ trouble: "no-room", sent: 9 });
    expect(isSaving(full.training.current())).toBe(false);
    // Still full. Then there is room again.
    await full.training.tryAgain();
    expect(full.said).not.toContain("tryAgain");
    answers["GET /phone"] = () => Response.json({ pictures: 9, deletes: 5, storage: "ok" });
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
    answers["GET /phone"] = () => Response.json({ pictures: 0, deletes: 8, storage: "ok" });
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
    expect(await t.training.deleteAll()).toBe(true);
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
    expect(await t.training.deleteAll()).toBe(false);
    expect(t.training.current()).toMatchObject({ sent: 212, waiting: 0 });
    answers["DELETE /phone/pictures"] = async () => {
      await real();
      throw new TypeError("the answer got lost");
    };
    expect(await t.training.deleteAll()).toBe(true);
  });
});

describe("the words", () => {
  const state = {
    known: true,
    saving: true,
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
      ["removed", "Stopped: this phone may no longer send"],
      ["enough", "Stopped for today"],
      ["not-loaded", "Scoring goes on. Reload the page to try again."],
    ] as const)
      expect(progressText({ ...state, trouble })).toEqual(["", expect.stringContaining(text)]);
    expect(deleteQuestion(212)).toBe(
      "Delete all pictures from this phone, also the 212 already sent? This can't be undone.",
    );
    expect(deleteQuestion(null)).toContain("also those already sent?");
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
