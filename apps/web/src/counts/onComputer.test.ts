import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { barSays, panelSays } from "../components/CountsPanel";
import { CountsHere, type CountsHereState } from "./computer";
import { keepKey, keptKey } from "./countKey";
import { isComputer, mayCount } from "./isComputer";
import { OnComputer } from "./onComputer";
import type { Trial } from "./trialType";

const NAME = "n".repeat(43);
const KEY = "k".repeat(43);

beforeEach(() => {
  const all = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => all.get(k) ?? null,
    setItem: (k: string, v: string) => void all.set(k, v),
    removeItem: (k: string) => void all.delete(k),
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const welcome = (counts = true): ServerMessage => ({
  ...{ type: "welcome", protocol: 4, room: "ROOM22", clientId: "me", role: "scoreboard" },
  ...(counts && { counts }),
});
const offered: ServerMessage = { type: "count.offered", number: 47, name: NAME, key: KEY };
/** What each camera phone said about this computer. */
const list = (...phones: ("yes" | "no" | null)[]): ServerMessage => ({
  type: "members",
  members: [
    { clientId: "me", role: "scoreboard", counts: { number: 47, name: NAME } },
    ...phones.map((said, i) => ({
      ...{ clientId: `c${i}`, role: "camera" as const },
      ...(said && { countedBy: { name: NAME, yes: said === "yes" } }),
    })),
  ],
});

/** `ms`: how long a look takes here. `fails`: so often its code can't be loaded. */
function start({ ms = 30, may = true, fails = 0 } = {}) {
  const sent: ClientMessageInput[] = [];
  let loads = 0;
  let disposed = 0;
  const countsHere = (room: string) =>
    new CountsHere({
      room,
      start: () =>
        Promise.resolve({
          detector: {
            find: () => Promise.resolve({ calibration: [], tips: [] }),
            dispose: () => Promise.resolve(void disposed++),
          },
          ...{ chip: null, file: "m", side: 640, ms },
        }),
    });
  const load = () =>
    ++loads <= fails ? Promise.reject(new Error("offline")) : Promise.resolve({ countsHere } as unknown as Trial);
  const screen = new OnComputer("ROOM22", load, () => Promise.resolve(may));
  const states = () => sent.flatMap((m) => (m.type === "count.offer" ? [m.state] : []));
  return { screen, sent, states, loads: () => loads, disposed: () => disposed };
}
async function open(o?: Parameters<typeof start>[0]) {
  const r = start(o);
  r.screen.received(welcome());
  r.screen.connected((m) => r.sent.push(m));
  await pass(0);
  return r;
}

describe("a page with the score on a computer", () => {
  it("only says that it can, until somebody presses for it", async () => {
    const r = await open();
    expect(r.screen.current()).toMatchObject({ may: true, on: null });
    expect(r.states()).toEqual(["can"]);
    expect(r.loads()).toBe(0);
    await r.screen.begin();
    await pass(0);
    expect(r.screen.current().on?.state.is).toBe("offers");
    expect(r.states()).toEqual(["can", "offers"]);
  });

  it("says nothing on a TV or a phone, or when this server doesn't let it", async () => {
    const tv = await open({ may: false });
    expect(tv.states()).toEqual([]);
    const r = start();
    r.screen.received(welcome(false));
    r.screen.connected((m) => r.sent.push(m));
    await pass(0);
    expect(r.screen.current().may).toBe(false);
    expect(r.states()).toEqual([]);
  });

  it("goes on after a reload without a press, and not after a stop", async () => {
    keepKey("ROOM22", KEY);
    const r = await open();
    expect(r.screen.current().on?.state.is).toBe("offers");
    expect(r.sent).toEqual([{ type: "count.offer", state: "offers", key: KEY }]);
    r.screen.stop();
    expect(r.screen.current().on).toBeNull();
    expect(r.states()).toEqual(["offers", "off", "can"]);
    expect(keptKey("ROOM22")).toBeNull();
    expect(r.disposed()).toBe(0);
    await pass(2000);
    expect(r.disposed()).toBe(1);
  });

  it("offers nothing when a look takes too long here", async () => {
    const r = await open({ ms: 119 });
    await r.screen.begin();
    await pass(0);
    expect(r.screen.current().on?.state.is).toBe("slow");
    expect(r.states()).toEqual(["can"]);
    expect(r.disposed()).toBe(1);
    const fast = await open({ ms: 118 });
    await fast.screen.begin();
    await pass(0);
    expect(fast.screen.current().on?.state.is).toBe("offers");
  });

  it("goes on when somebody presses once more, and knows who was there before the press", async () => {
    const r = await open();
    r.screen.received(list(null));
    await r.screen.begin();
    await pass(0);
    expect(r.screen.current().on?.state.cameras).toBe(1);
    const { counts } = r.screen.current().on!;
    await r.screen.begin();
    await pass(0);
    expect(r.screen.current().on?.counts).toBe(counts);
    expect([r.loads(), r.disposed()]).toEqual([1, 0]);
  });

  it("only looks at the phones at its own board, and at what they said about itself", async () => {
    const r = await open();
    await r.screen.begin();
    await pass(0);
    const other = { name: "o".repeat(43), yes: true };
    r.screen.received({
      type: "members",
      members: [
        { clientId: "me", role: "scoreboard", board: 1, counts: { number: 47, name: NAME } },
        { clientId: "a", role: "camera", board: 1, countedBy: other },
        { clientId: "b", role: "camera", board: 2, countedBy: { name: NAME, yes: true } },
      ],
    });
    expect(r.screen.current().on!.state).toMatchObject({ cameras: 1, yes: 0, no: 0 });
    // Nobody here said yes to it, so there is nobody that it can't reach.
    await pass(20_000);
    expect(r.screen.current().on!.state.isApart).toBe(false);
  });

  it("can be pressed again when its code didn't load", async () => {
    const r = await open({ fails: 1 });
    await r.screen.begin();
    expect(r.screen.current()).toMatchObject({ on: null, failed: true });
    await r.screen.begin();
    await pass(0);
    expect(r.screen.current()).toMatchObject({ failed: false, on: { state: { is: "offers" } } });
  });

  it("becomes another computer when it was taken over by another tab", async () => {
    const r = await open();
    await r.screen.begin();
    await pass(0);
    r.screen.received(offered);
    r.screen.received(list());
    r.screen.received({ type: "members", members: [{ clientId: "me", role: "scoreboard" }] });
    expect(r.screen.current().on?.state.is).toBe("taken");
    r.sent.length = 0;
    await r.screen.begin();
    await pass(0);
    expect(r.sent).toEqual([{ type: "count.offer", state: "offers" }]);
  });

  it("knows what the phones said, and when they can't reach it", async () => {
    const r = await open();
    await r.screen.begin();
    await pass(0);
    r.screen.received(offered);
    const now = () => r.screen.current().on!.state;
    r.screen.received(list("no", null));
    expect(now()).toMatchObject({ cameras: 2, yes: 0, no: 1, isApart: false });
    r.screen.received(list("yes"));
    await pass(11_000);
    expect(now()).toMatchObject({ cameras: 1, yes: 1, isApart: false });
    await pass(3000);
    expect(now().isApart).toBe(true);
    r.sent.length = 0;
    r.screen.current().on!.counts.tryAgain();
    expect(now().isApart).toBe(false);
    expect(r.sent).toEqual([{ type: "count.offer", state: "offers", key: KEY }]);
  });
});

describe("what it says", () => {
  const state = (more: Partial<CountsHereState> = {}): CountsHereState => ({
    ...{ is: "offers", number: 47, phones: 0, looks: 0, why: "" },
    ...{ counting: 0, cameras: 1, yes: 0, no: 0, isApart: false, ...more },
  });
  const title = (more?: Partial<CountsHereState>, isFirefox = false) => panelSays(state(more), false, isFirefox).title;

  it("in the panel, step by step", () => {
    expect(title({ is: "loading" })).toBe("Can this computer count?");
    expect(title({ cameras: 0 })).toBe("No camera phone yet");
    expect(panelSays(state(), false, false)).toMatchObject({ title: "Say yes on the camera phone", number: 47 });
    expect(panelSays(state(), true, false).text).toContain("open Camera settings");
    expect(title({ yes: 1, phones: 1 })).toBe("Computer 47 counts during games");
    expect(title({ yes: 1, isApart: true })).toBe("Can't reach the phone");
    // One of two is there.
    expect(title({ cameras: 2, yes: 2, phones: 1, isApart: true })).toBe("Computer 47 counts during games");
    expect(title({ no: 1 })).toBe("The phone said no");
    // The other one still has to answer.
    expect(title({ cameras: 2, no: 1 })).toBe("Say yes on the camera phone");
    expect([title({ is: "slow" }), title({ is: "slow" }, true)]).toEqual([
      "This computer is too slow",
      "Too slow in this browser",
    ]);
  });

  it("in the bar: who counts, and nothing when another text says what to do", () => {
    const bar = (more: Partial<CountsHereState>, nothing = false) => barSays(state(more), nothing)?.text ?? null;
    expect(bar({})).toBe("Waiting for the phone");
    expect(bar({ yes: 1, counting: 1 })).toBe("Counting here");
    expect(bar({ yes: 1 })).toBe("The phone counts");
    expect(bar({ no: 1 })).toBe("The phone counts");
    expect(bar({ cameras: 2, yes: 2, counting: 1 })).toBe("Counting for 1 of 2 phones");
    expect([bar({ yes: 1, counting: 1 }, true), bar({ cameras: 0 }), bar({ is: "slow" })]).toEqual([null, null, null]);
  });
});

describe("whether this is a computer", () => {
  const is = (userAgent: string, maxTouchPoints = 0) => isComputer({ userAgent, maxTouchPoints });
  it("is asked of what the browser says", () => {
    expect(is("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0")).toBe(true);
    // A laptop with a touch screen.
    expect(is("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/159.0 Safari/537.36", 10)).toBe(
      true,
    );
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15";
    expect([is(mac), is(mac, 5)]).toEqual([true, false]);
    expect(is("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/159.0 Safari/537.36")).toBe(true);
    for (const other of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/159.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
      "Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 Chrome/120.0 TV Safari/537.36",
      "Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 CrKey/1.56",
    ])
      expect(is(other), other).toBe(false);
  });

  it("only counts when the page can use a graphics chip", async () => {
    const pc = { userAgent: "Windows NT 10.0", maxTouchPoints: 0 };
    const gpu = (chip: unknown) => ({ requestAdapter: () => Promise.resolve(chip) });
    expect(await mayCount(pc)).toBe(false);
    expect(await mayCount({ ...pc, gpu: gpu(null) })).toBe(false);
    expect(await mayCount({ ...pc, gpu: gpu({}) })).toBe(true);
    expect(await mayCount({ ...pc, userAgent: "Android", gpu: gpu({}) })).toBe(false);
  });
});
