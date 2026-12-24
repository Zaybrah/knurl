import type { VideoSignal } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SteadySquare } from "./steadySquare";
import { BELIEVE_MS, CONNECT_MS, NO_BOARD_MS, TvCamera, type Situation, type TvState } from "./tvCamera";

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => void vi.useRealTimers());

const PLAYING: Situation = {
  ...{ on: true, connected: true, screens: ["tv1"], game: "g1" },
  ...{ legOver: false, seesBoard: true, paused: false },
};

function setup(start: Partial<Situation> = {}, breaks: { link?: boolean; offer?: boolean; sending?: boolean } = {}) {
  const sent: { to: string; data: VideoSignal }[] = [];
  const links: { lost: () => void; closed: boolean; sends: boolean; answer?: string }[] = [];
  const states: TvState[] = [];
  const failed: string[] = [];
  const notes: string[] = [];
  let calls = 0;
  const tv = new TvCamera({
    send: (to, data) => void sent.push({ to, data }),
    link: (lost) => {
      if (breaks.link) throw new Error("no peer");
      const link = { lost, closed: false, sends: true } as (typeof links)[number];
      links.push(link);
      return {
        offer: () => (breaks.offer ? Promise.reject(new Error("no offer")) : Promise.resolve("v=0")),
        answered: (sdp) => {
          link.answer = sdp;
          return Promise.resolve();
        },
        sending: (on) => {
          if (breaks.sending) throw new Error("no");
          link.sends = on;
        },
        close: () => void (link.closed = true),
      };
    },
    changed: (s) => void states.push(s),
    failed: (step) => void failed.push(step),
    note: (what) => void notes.push(what),
    newCall: () => `call${++calls}`,
  });
  let now = { ...PLAYING, ...start };
  const change = (next: Partial<Situation>) => tv.update((now = { ...now, ...next }));
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** Of the last offer. */
  const last = () => {
    const offer = sent.filter((s) => s.data.kind === "offer").at(-1)!;
    return { to: offer.to, call: offer.data.call };
  };
  const say = (data: object, { to, call } = last()) => tv.received(to, { call, ...data } as VideoSignal);
  /** The screen answers, and has the picture. */
  const shows = async () => {
    await wait(0);
    say({ kind: "answer", sdp: "v=0 answer" });
    say({ kind: "shows", on: true });
  };
  /** The camera looks this often, for this long. */
  const look = async (perSecond: number, ms: number) => {
    for (let t = 0; t < ms; t += 1000 / perSecond) {
      await wait(1000 / perSecond);
      tv.looked();
    }
  };
  const kinds = () => sent.map(({ to, data }) => `${to} ${data.kind}${data.kind === "stops" ? ` ${data.reason}` : ""}`);
  change({});
  return {
    tv,
    sent,
    links,
    states,
    failed,
    notes,
    change,
    wait,
    last,
    say,
    shows,
    look,
    kinds,
    state: () => tv.current(),
  };
}

describe("one screen at a time", () => {
  it("connects during a game, and only says that it is on the TV once the screen has the picture", async () => {
    const s = setup({ game: null });
    expect([s.state(), s.sent]).toEqual([{ is: "waiting" }, []]);
    s.change({ game: "g1" });
    expect(s.state()).toEqual({ is: "connecting" });
    await s.wait(0);
    expect(s.sent).toEqual([{ to: "tv1", data: { kind: "offer", call: "call1", sdp: "v=0" } }]);
    s.say({ kind: "answer", sdp: "v=0 answer" });
    expect(s.links[0]!.answer).toBe("v=0 answer");
    expect(s.state()).toEqual({ is: "connecting" });
    s.say({ kind: "shows", on: true });
    expect(s.state()).toEqual({ is: "shown", otherScreens: false });
    s.change({ screens: ["tv1", "tv2"] });
    expect(s.state()).toEqual({ is: "shown", otherScreens: true });
    await s.wait(CONNECT_MS);
    expect(s.links).toHaveLength(1);
  });

  it("takes the next screen when one can't show it, can't be reached or leaves", async () => {
    const s = setup({ screens: ["tv1", "tv2", "tv3"] });
    await s.wait(0);
    s.say({ kind: "cant", reason: "unsupported" });
    await s.wait(0);
    expect(s.last()).toEqual({ to: "tv2", call: "call2" });
    expect(s.state()).toEqual({ is: "connecting" });
    await s.wait(CONNECT_MS);
    expect(s.last().to).toBe("tv3");
    await s.shows();
    // Those before it are tried again in the next game, and not now.
    s.change({ screens: ["tv1", "tv2"] });
    expect(s.state()).toEqual({ is: "failed", why: "unreachable" });
    expect(s.links.map((l) => l.closed)).toEqual([true, true, true]);
    s.change({ screens: ["tv1", "tv2", "tv4"] });
    await s.wait(0);
    expect(s.last().to).toBe("tv4");
    s.change({ game: "g2" });
    s.change({ screens: ["tv1", "tv2"] });
    await s.wait(0);
    expect(s.last().to).toBe("tv1");
  });

  it("sends nothing before the server knows that it is this phone", async () => {
    const s = setup({ connected: false });
    await s.wait(60_000);
    expect([s.state(), s.links.length, s.sent]).toEqual([{ is: "connecting" }, 0, []]);
    s.change({ connected: true });
    await s.wait(0);
    expect(s.kinds()).toEqual(["tv1 offer"]);
  });

  it("doesn't call it dropping out when a screen never had the picture", async () => {
    const s = setup({ screens: ["tv1", "tv2"] });
    await s.wait(0);
    s.links[0]!.lost();
    expect(s.state()).toEqual({ is: "connecting" });
    await s.wait(0);
    expect(s.last().to).toBe("tv2");
    s.links[1]!.lost();
    expect(s.state()).toEqual({ is: "failed", why: "unreachable" });
  });

  it("says why the last one couldn't, and starts from the first when someone tries again", async () => {
    const s = setup({ screens: [] });
    expect(s.state()).toEqual({ is: "no-screen" });
    s.change({ screens: ["tv1", "tv2"] });
    await s.wait(0);
    s.say({ kind: "cant", reason: "unsupported" });
    await s.wait(0);
    s.say({ kind: "cant", reason: "no-room" });
    expect(s.state()).toEqual({ is: "failed", why: "no-room" });
    s.tv.tryAgain();
    await s.wait(0);
    expect(s.last().to).toBe("tv1");
    expect(s.state()).toEqual({ is: "connecting" });
  });

  it("ignores what belongs to an earlier try, or comes from another screen", async () => {
    const s = setup({ screens: ["tv1", "tv2"] });
    await s.wait(0);
    const first = s.last();
    s.say({ kind: "cant", reason: "no-room" });
    await s.wait(0);
    s.say({ kind: "shows", on: true }, first);
    s.say({ kind: "answer", sdp: "x" }, { to: "tv1", call: s.last().call });
    s.say({ kind: "shows", on: true }, { to: "tv2", call: first.call });
    expect(s.state()).toEqual({ is: "connecting" });
    expect(s.links[1]!.answer).toBeUndefined();
  });
});

describe("when it drops out", () => {
  it("tries again, and after three times in a game it waits for the next one", async () => {
    const s = setup();
    for (const n of [1, 2, 3]) {
      await s.shows();
      expect(s.state()).toEqual({ is: "shown", otherScreens: false });
      if (n === 2) s.say({ kind: "shows", on: false });
      else s.links.at(-1)!.lost();
      expect(s.state()).toEqual({ is: n < 3 ? "dropped" : "given-up" });
    }
    await s.wait(60_000);
    expect(s.links).toHaveLength(3);
    s.change({ game: "g2" });
    await s.shows();
    expect(s.state()).toEqual({ is: "shown", otherScreens: false });
  });

  it("doesn't go on saying that it's on the TV when the screen is silent about it", async () => {
    const s = setup();
    await s.shows();
    for (let i = 0; i < 6; i++) {
      await s.wait(10_000);
      s.say({ kind: "shows", on: true });
    }
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 1]);
    // From another screen it says nothing about this one.
    await s.wait(10_000);
    s.say({ kind: "shows", on: true }, { to: "tv2", call: s.last().call });
    await s.wait(BELIEVE_MS - 10_001);
    expect(s.state()).toMatchObject({ is: "shown" });
    await s.wait(1);
    expect(s.state()).toEqual({ is: "dropped" });
    await s.shows();
    // A screen without pictures has nothing to say.
    s.change({ paused: true });
    await s.wait(60_000);
    s.change({ paused: false });
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 2]);
    await s.wait(BELIEVE_MS);
    expect(s.state()).toEqual({ is: "dropped" });
  });

  it("keeps the video while only the connection to the server is gone", async () => {
    const s = setup();
    await s.shows();
    s.change({ connected: false, screens: [] });
    expect(s.links[0]!.closed).toBe(false);
    expect(s.state()).toMatchObject({ is: "shown" });
    s.change({ connected: true, screens: ["tv1"] });
    expect(s.links).toHaveLength(1);
  });
});

describe("why the pictures stop", () => {
  it.each<[string, Partial<Situation>, Partial<Situation>, string, TvState]>([
    ["the leg is over", { legOver: true }, { legOver: false }, "leg-over", { is: "waiting" }],
    ["the camera is paused", { paused: true }, { paused: false }, "paused", { is: "stopped", why: "paused" }],
  ])("tells the screen first when %s, and goes on afterwards", async (_, stop, go, reason, state) => {
    const s = setup();
    await s.shows();
    s.change(stop);
    expect([s.kinds().at(-1), s.links[0]!.sends]).toEqual([`tv1 stops ${reason}`, true]);
    expect(s.state()).toEqual(state);
    await s.wait(249);
    expect(s.links[0]!.sends).toBe(true);
    await s.wait(1);
    expect(s.links[0]).toMatchObject({ sends: false, closed: false });
    // The screen has no picture now. That isn't dropping out.
    s.say({ kind: "shows", on: false });
    s.change(go);
    expect([s.kinds().at(-1), s.links[0]!.sends, s.links.length]).toEqual(["tv1 resumes", true, 1]);
    expect(s.state()).toMatchObject({ is: "shown" });
  });

  it("waits ten seconds for the board", async () => {
    const s = setup();
    await s.shows();
    s.change({ seesBoard: false });
    await s.wait(NO_BOARD_MS - 1);
    s.change({ screens: ["tv1", "tv2"] });
    expect(s.state()).toMatchObject({ is: "shown" });
    await s.wait(1);
    expect(s.state()).toEqual({ is: "stopped", why: "no-board" });
    expect(s.kinds().at(-1)).toBe("tv1 stops no-board");
    s.change({ seesBoard: true });
    expect(s.state()).toMatchObject({ is: "shown" });
    s.change({ seesBoard: false });
    await s.wait(5000);
    s.change({ seesBoard: true });
    s.change({ seesBoard: false });
    await s.wait(NO_BOARD_MS - 1);
    expect(s.state()).toMatchObject({ is: "shown" });
  });

  it("stops for this game when the camera looks too little, and starts again in the next one", async () => {
    const s = setup();
    await s.shows();
    await s.look(5, 8000);
    expect(s.state()).toMatchObject({ is: "shown" });
    await s.look(2, 6000);
    expect(s.state()).toEqual({ is: "stopped", why: "slow" });
    expect(s.kinds().at(-1)).toBe("tv1 stops slow");
    await s.wait(250);
    expect(s.links[0]!.closed).toBe(true);
    await s.look(10, 20_000);
    s.change({ legOver: true });
    s.change({ legOver: false });
    expect([s.state(), s.links.length]).toEqual([{ is: "stopped", why: "slow" }, 1]);
    s.change({ game: "g2" });
    expect([s.state(), s.links.length]).toEqual([{ is: "connecting" }, 2]);
  });

  it("also notices when the camera doesn't look at all, but not while nothing is sent", async () => {
    const s = setup();
    await s.shows();
    s.change({ paused: true });
    await s.wait(20_000);
    s.tv.checkSpeed();
    expect(s.state()).toEqual({ is: "stopped", why: "paused" });
    s.change({ paused: false });
    s.tv.checkSpeed();
    expect(s.state()).toMatchObject({ is: "shown" });
    await s.wait(5000);
    s.tv.checkSpeed();
    expect(s.state()).toEqual({ is: "stopped", why: "slow" });
  });

  it("ends at once when someone turns it off", async () => {
    const s = setup();
    await s.shows();
    s.change({ on: false });
    expect([s.state(), s.links[0]!.closed]).toEqual([{ is: "off" }, true]);
    await s.wait(60_000);
    expect(s.links).toHaveLength(1);
  });
});

it("tells why, each time the picture goes", async () => {
  const s = setup({ screens: ["tv1", "tv2"] });
  await s.wait(0);
  s.say({ kind: "cant", reason: "unsupported" });
  await s.shows();
  s.change({ paused: true });
  s.change({ paused: false });
  s.say({ kind: "shows", on: false });
  await s.shows();
  s.links.at(-1)!.lost();
  await s.shows();
  await s.wait(BELIEVE_MS);
  expect(s.notes).toEqual([
    "not on this screen: unsupported",
    "on the screen",
    "stops: paused",
    "goes on",
    "gone: the screen has no new picture",
    "on the screen",
    "gone: the connection was lost",
    "on the screen",
    "gone: the screen no longer says that it is there",
  ]);
});

it("never lets anything that goes wrong get out", async () => {
  const broken = setup({}, { link: true });
  expect([broken.state(), broken.failed.length]).toEqual([{ is: "given-up" }, 1]);
  expect(() => broken.change({ screens: ["tv1", "tv2"] })).not.toThrow();
  const noOffer = setup({}, { offer: true });
  await noOffer.wait(0);
  expect([noOffer.state(), noOffer.failed]).toEqual([{ is: "failed", why: "unreachable" }, ["the offer"]]);
  const s = setup({}, { sending: true });
  await s.shows();
  s.change({ paused: true });
  await s.wait(250);
  expect(s.state()).toEqual({ is: "given-up" });
  expect(() => s.tv.looked()).not.toThrow();
  s.tv.close();
});

it("keeps the square still until the board has really moved", () => {
  const square = new SteadySquare();
  const at = (x: number, size = 600) => ({ x, y: 100, size });
  square.seen(at(200), 0);
  for (let t = 100; t < 5000; t += 100) square.seen(at(t % 200 ? 212 : 190), t);
  expect(square.current()).toEqual(at(200));
  // Someone bumps the stand, and it's back within two seconds.
  square.seen(at(300), 5000);
  square.seen(at(300), 6900);
  square.seen(at(201), 7000);
  square.seen(at(300), 7100);
  expect(square.current()).toEqual(at(200));
  square.seen(at(302), 9100);
  expect(square.current()).toEqual(at(302));
  square.forget();
  square.seen(at(10, 300), 9200);
  expect(square.current()).toEqual(at(10, 300));
});
