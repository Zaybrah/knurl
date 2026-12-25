import type { VideoSignal } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Watching, type Window } from "./watching";

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterEach(() => void vi.useRealTimers());

function setup({ unsupported = false, breaks = false } = {}) {
  const sent: string[] = [];
  const failed: string[] = [];
  const notes: string[] = [];
  const windows: Window[] = [];
  const receivers: { pictures: number; connected: boolean; closed: boolean }[] = [];
  const tv = new Watching({
    send: (to, data) =>
      void sent.push(
        [to, data.call, data.kind, "reason" in data ? data.reason : "on" in data ? data.on : ""].join(" ").trim(),
      ),
    receiver: unsupported
      ? null
      : () => {
          const r = { pictures: 0, connected: false, closed: false };
          receivers.push(r);
          return {
            answer: () => (breaks ? Promise.reject(new Error("no")) : Promise.resolve("v=0")),
            pictures: () => r.pictures,
            connected: () => r.connected,
            close: () => void (r.closed = true),
          };
        },
    changed: (w) => void windows.push(w),
    failed: (step) => void failed.push(step),
    note: (what) => void notes.push(what),
  });
  const room = { game: "g1" as string | null, phone: "p1" as string | null, hasRoom: true };
  const change = (next: Partial<typeof room>) => tv.update(Object.assign(room, next));
  const say = (data: object, from = "p1", call = "a") => tv.received(from, { call, ...data } as VideoSignal);
  const call = async (name = "a", from = "p1") => {
    say({ kind: "offer", sdp: "v=0" }, from, name);
    await Promise.resolve();
    await Promise.resolve();
  };
  /** So long, with new pictures or without. */
  const wait = (ms: number, comes = true) => {
    for (let t = 0; t < ms; t += 250) {
      vi.advanceTimersByTime(250);
      if (comes) receivers.at(-1)!.pictures += 4;
      tv.look();
    }
  };
  change({});
  return { tv, sent, failed, notes, windows, receivers, change, say, call, wait, now: () => tv.current() };
}
const PICTURE = { is: "picture" };
const NOTHING = { is: "nothing" };
const text = (why: string) => ({ is: "text", why });

describe("the window", () => {
  it("comes with the first picture and not before, and the phone hears it", async () => {
    const s = setup();
    await s.call();
    s.wait(5000, false);
    expect([s.sent, s.windows]).toEqual([["p1 a answer"], []]);
    s.wait(250);
    expect(s.now()).toEqual(PICTURE);
    expect(s.sent).toEqual(["p1 a answer", "p1 a shows true"]);
    // Again every 10 seconds, for as long as it is there.
    s.wait(30_000);
    expect(s.sent.slice(2)).toEqual(["p1 a shows true", "p1 a shows true", "p1 a shows true"]);
    expect(s.windows).toHaveLength(1);
    s.wait(2000, false);
    s.wait(1500, false);
    expect(s.sent.at(-1)).toBe("p1 a shows false");
  });

  it.each([
    ["they can't reach each other", false, "unreachable"],
    ["no picture comes over the connection", true, "no-picture"],
  ])("says after 15 seconds that %s, for 20 seconds", async (_, connected, why) => {
    const s = setup();
    await s.call();
    s.receivers[0]!.connected = connected;
    s.wait(14_750, false);
    expect(s.now()).toEqual(NOTHING);
    s.wait(250, false);
    expect(s.now()).toEqual(text(why));
    expect(s.receivers[0]!.closed).toBe(true);
    s.wait(19_750, false);
    expect(s.now()).toEqual(text(why));
    s.wait(250, false);
    expect(s.now()).toEqual(NOTHING);
  });

  it("never keeps an old picture: a text after two seconds, and back after two good ones", async () => {
    const s = setup();
    await s.call();
    s.wait(1000);
    s.wait(1750, false);
    expect(s.now()).toEqual(PICTURE);
    s.wait(250, false);
    expect(s.now()).toEqual(text("lost"));
    expect(s.sent.at(-1)).toBe("p1 a shows false");
    // Back for a moment doesn't count.
    s.wait(1500);
    s.wait(3000, false);
    s.wait(2000);
    expect(s.now()).toEqual(text("lost"));
    s.wait(250);
    expect(s.now()).toEqual(PICTURE);
    expect(s.sent.at(-1)).toBe("p1 a shows true");
  });

  it("also waits for two good seconds when the phone calls again after a break", async () => {
    const s = setup();
    await s.call("a");
    s.wait(1000);
    s.wait(2000, false);
    await s.call("b");
    s.wait(2000);
    expect(s.now()).toEqual(text("lost"));
    s.wait(250);
    expect(s.now()).toEqual(PICTURE);
    expect(s.sent.at(-1)).toBe("p1 b shows true");
  });

  it("stays away after three times in a game, until the next one", async () => {
    const s = setup();
    for (const n of [1, 2, 3]) {
      await s.call(`c${n}`);
      s.wait(2500);
      expect(s.now()).toEqual(PICTURE);
      s.wait(2000, false);
      expect(s.now()).toEqual(n < 3 ? text("lost") : NOTHING);
    }
    s.change({ game: "g2" });
    await s.call("c4");
    s.wait(1000);
    s.wait(2000, false);
    expect(s.now()).toEqual(text("lost"));
  });

  it.each([
    ["slow", 10_000],
    ["no-board", 60_000],
    ["paused", 60_000],
  ])("says why the phone stops: %s, for as long as the design says", async (reason, ms) => {
    const s = setup();
    await s.call();
    s.wait(1000);
    s.say({ kind: "stops", reason });
    expect(s.now()).toEqual(text(reason));
    s.wait(ms - 250, false);
    expect(s.now()).toEqual(text(reason));
    s.wait(250, false);
    expect(s.now()).toEqual(NOTHING);
    // No picture is coming, and that isn't "lost".
    expect(s.sent).toEqual(["p1 a answer", "p1 a shows true"]);
    s.say({ kind: "resumes" });
    s.wait(1750);
    expect(s.now()).toEqual(NOTHING);
    s.wait(500);
    expect(s.now()).toEqual(PICTURE);
  });

  it("goes without a word when the leg is over, the game ends or someone turns it off", async () => {
    for (const ends of [
      (s: ReturnType<typeof setup>) => s.say({ kind: "stops", reason: "leg-over" }),
      (s: ReturnType<typeof setup>) => s.change({ game: null }),
      (s: ReturnType<typeof setup>) => s.change({ phone: null }),
    ]) {
      const s = setup();
      await s.call();
      s.wait(1000);
      ends(s);
      expect(s.now()).toEqual(NOTHING);
    }
  });
});

it("stays where it is when someone starts a new game right away, but a text goes", async () => {
  const s = setup();
  await s.call();
  s.wait(1000);
  s.change({ game: "g2" });
  expect([s.now(), s.windows.length]).toEqual([PICTURE, 1]);
  s.say({ kind: "stops", reason: "slow" });
  s.change({ game: "g3" });
  expect(s.now()).toEqual(NOTHING);
});

it("tells why, each time the window comes or goes", async () => {
  const s = setup();
  await s.call();
  s.wait(1000);
  s.wait(2000, false);
  s.wait(2500);
  s.say({ kind: "stops", reason: "slow" });
  s.wait(10_000, false);
  s.say({ kind: "resumes" });
  s.wait(2500);
  s.change({ phone: null });
  expect(s.notes).toEqual([
    "picture: new pictures",
    "text: no new picture for 2 seconds",
    "picture: new pictures",
    "text: the phone stops: slow",
    "nothing: the text was there long enough",
    "picture: new pictures",
    "nothing: this phone is no longer for the TV",
  ]);
});

describe("a call", () => {
  it("is refused with the reason when this screen can't show it", async () => {
    const old = setup({ unsupported: true });
    await old.call();
    expect([old.sent, old.now()]).toEqual([["p1 a cant unsupported"], NOTHING]);
    const s = setup();
    s.change({ hasRoom: false });
    await s.call();
    expect(s.sent).toEqual(["p1 a cant no-room"]);
    s.change({ hasRoom: true });
    await s.call("b");
    s.wait(1000);
    s.change({ hasRoom: false });
    expect([s.sent.at(-1), s.now(), s.receivers[0]!.closed]).toEqual(["p1 b cant no-room", NOTHING, true]);
  });

  it("takes the place of the one before, and what is said about that one is ignored", async () => {
    const s = setup();
    await s.call("a");
    s.wait(1000);
    s.change({ phone: "p2" });
    expect([s.now(), s.receivers[0]!.closed]).toEqual([NOTHING, true]);
    await s.call("b", "p2");
    s.wait(1000);
    s.say({ kind: "stops", reason: "slow" }, "p1", "a");
    s.say({ kind: "stops", reason: "slow" }, "p2", "a");
    s.say({ kind: "stops", reason: "slow" }, "p1", "b");
    expect(s.now()).toEqual(PICTURE);
  });

  it("that goes wrong never gets out", async () => {
    const s = setup({ breaks: true });
    await s.call();
    expect([s.sent, s.failed, s.now()]).toEqual([["p1 a cant unsupported"], ["the answer"], NOTHING]);
    const t = setup();
    await t.call();
    t.wait(1000);
    Object.defineProperty(t.receivers[0]!, "pictures", {
      get: () => {
        throw new Error("gone");
      },
    });
    expect(() => t.tv.look()).not.toThrow();
    expect([t.now(), t.failed]).toEqual([NOTHING, ["the picture"]]);
  });
});
