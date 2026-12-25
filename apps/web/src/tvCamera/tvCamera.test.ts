import type { VideoSignal } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SteadySquare } from "./steadySquare";
import { BELIEVE_MS, CONNECT_MS, NO_BOARD_MS, PAUSED, TvCamera, type Situation, type TvState } from "./tvCamera";

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => void vi.useRealTimers());

const PLAYING: Situation = {
  ...{ on: true, connected: true, screens: ["tv1"], game: "g1" },
  ...{ legOver: false, seesBoard: true, paused: false },
};

function setup(
  start: Partial<Situation> = {},
  breaks: { link?: boolean; offer?: boolean; sending?: boolean; enoughLooks?: number | undefined } = {},
) {
  const sent: { to: string; data: VideoSignal }[] = [];
  const out: boolean[] = [];
  const links: { up: () => void; lost: () => void; closed: boolean; sends: boolean; answer?: string }[] = [];
  const states: TvState[] = [];
  const failed: string[] = [];
  const notes: string[] = [];
  let calls = 0;
  const tv = new TvCamera({
    send: (to, data) => void sent.push({ to, data }),
    sends: (on) => void out.push(on),
    link: ({ up, lost }) => {
      if (breaks.link) throw new Error("no peer");
      const link = { up, lost, closed: false, sends: true } as (typeof links)[number];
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
        sent: () => Promise.resolve(null),
        close: () => void (link.closed = true),
      };
    },
    changed: (s) => void states.push(s),
    failed: (step) => void failed.push(step),
    note: (what) => void notes.push(what),
    newCall: () => `call${++calls}`,
    enoughLooks: breaks.enoughLooks,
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
    out,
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

  it("says when they are connected and the screen shows no picture, and someone can try again", async () => {
    const s = setup();
    await s.wait(0);
    s.say({ kind: "answer", sdp: "v=0 answer" });
    s.links[0]!.up();
    await s.wait(CONNECT_MS - 1);
    expect(s.state()).toEqual({ is: "connecting" });
    await s.wait(1);
    expect([s.state(), s.out.at(-1)]).toEqual([{ is: "failed", why: "no-picture" }, false]);
    s.tv.tryAgain();
    await s.wait(CONNECT_MS);
    expect(s.state()).toEqual({ is: "failed", why: "unreachable" });
    // Also after a stop, and what the screen said can have been lost with the connection to the server.
    s.tv.tryAgain();
    s.links[2]!.up();
    s.change({ paused: true });
    await s.wait(CONNECT_MS);
    s.change({ paused: false });
    await s.wait(CONNECT_MS);
    expect(s.state()).toEqual({ is: "failed", why: "no-picture" });
    s.change({ connected: false });
    s.change({ connected: true });
    await s.shows();
    expect(s.state()).toEqual({ is: "shown", otherScreens: false });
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

  it("tries again by itself when the connection was there and went before the screen said that it has the picture", async () => {
    const s = setup();
    await s.wait(0);
    s.links[0]!.up();
    s.links[0]!.lost();
    expect(s.state()).toEqual({ is: "dropped" });
    // The Wi-Fi is still gone, and the phone finds that out later than it tries again.
    await s.wait(CONNECT_MS);
    expect(s.state()).toEqual({ is: "failed", why: "unreachable" });
    s.change({ connected: false });
    s.change({ connected: true });
    await s.shows();
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 3]);
  });

  it("starts afresh when the phone was away from the server before the screen said that it has the picture", async () => {
    const s = setup();
    await s.wait(0);
    s.links[0]!.up();
    // The screen knows it under another name now, so nobody can confirm the first try any more.
    s.change({ connected: false });
    await s.wait(5000);
    s.change({ connected: true });
    expect(s.links.map((l) => l.closed)).toEqual([true, false]);
    await s.shows();
    await s.wait(CONNECT_MS);
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 2]);
    // One that is on the screen stays: the video doesn't go over the server.
    s.change({ connected: false });
    s.change({ connected: true });
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 2]);
  });

  it("doesn't ask a screen again that can't show it, also not after a lost connection to the server", async () => {
    const s = setup();
    await s.wait(0);
    s.say({ kind: "cant", reason: "unsupported" });
    s.change({ connected: false });
    s.change({ connected: true });
    expect([s.state(), s.links.length]).toEqual([{ is: "failed", why: "unsupported" }, 1]);
  });

  it("gives up for this game on a connection that keeps going before there is a picture", async () => {
    const s = setup();
    for (let i = 0; i < 3; i++) {
      await s.wait(0);
      s.links.at(-1)!.up();
      s.links.at(-1)!.lost();
    }
    expect([s.state(), s.links.length]).toEqual([{ is: "given-up" }, 3]);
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

  it("needs three looks a second, unless a test says otherwise", async () => {
    for (const [enoughLooks, perSecond, is] of [
      [undefined, 3.4, "shown"],
      [undefined, 2.6, "stopped"],
      [0, 0.5, "shown"],
      [1000, 10, "stopped"],
    ] as const) {
      const s = setup({}, { enoughLooks });
      await s.shows();
      await s.look(perSecond, 8000);
      expect(s.state(), `${enoughLooks}, ${perSecond} a second`).toMatchObject({ is });
    }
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

  it("is a pause and not a slow phone when the camera stands still, for example during a call", async () => {
    const s = setup();
    await s.shows();
    await s.look(6, 6000);
    /** No new picture so many times in a row, so the model has nothing to look at either. */
    const stands = async (times: number) => {
      for (let i = 0; i < times; i++) {
        await s.wait(66);
        s.tv.camera(false);
      }
    };
    await stands(PAUSED - 1);
    expect(s.state()).toMatchObject({ is: "shown" });
    await stands(1);
    expect([s.state(), s.kinds().at(-1)]).toEqual([{ is: "stopped", why: "paused" }, "tv1 stops paused"]);
    await stands(500);
    expect([s.state(), s.links[0]!.sends]).toEqual([{ is: "stopped", why: "paused" }, false]);
    s.tv.camera(true);
    expect([s.state(), s.kinds().at(-1)]).toEqual([{ is: "shown", otherScreens: false }, "tv1 resumes"]);
    // It counts from there. Short stops never add up either.
    for (let i = 0; i < 10; i++) {
      await s.look(6, 1000);
      await stands(PAUSED - 1);
      s.tv.camera(true);
    }
    expect([s.state(), s.links.length]).toEqual([{ is: "shown", otherScreens: false }, 1]);
    // A phone that is only just fast enough, too.
    s.say({ kind: "shows", on: true });
    await s.look(3.4, 6000);
    await stands(PAUSED - 1);
    expect(s.state()).toMatchObject({ is: "shown" });
  });

  it("still sees a slow phone when the model keeps the page so busy that it hardly looks at the camera", async () => {
    const s = setup();
    await s.shows();
    for (let i = 0; i < 8; i++) {
      await s.wait(800);
      s.tv.looked();
      s.tv.camera(true);
      s.tv.camera(false);
    }
    expect(s.state()).toEqual({ is: "stopped", why: "slow" });
  });

  it("tries the next screen, also when the first one leaves while the camera stands still", async () => {
    const s = setup({ screens: ["tv1", "tv2"] });
    await s.shows();
    for (let i = 0; i < PAUSED; i++) s.tv.camera(false);
    expect(s.state()).toEqual({ is: "stopped", why: "paused" });
    s.change({ screens: ["tv2"] });
    await s.wait(0);
    expect([s.state(), s.last().to]).toEqual([{ is: "connecting" }, "tv2"]);
  });

  it("says that pictures leave this phone from when they can until they can't, whatever the screen says", async () => {
    const s = setup();
    await s.wait(0);
    s.say({ kind: "answer", sdp: "v=0" });
    expect(s.out).toEqual([]);
    s.links[0]!.up();
    expect([s.out, s.state()]).toEqual([[true], { is: "connecting" }]);
    // The reason goes first, so there are still pictures.
    s.change({ legOver: true });
    expect(s.out).toEqual([true]);
    await s.wait(250);
    expect(s.out).toEqual([true, false]);
    s.change({ legOver: false });
    expect(s.out).toEqual([true, false, true]);
    await s.wait(CONNECT_MS);
    expect([s.out.at(-1), s.state()]).toEqual([false, { is: "failed", why: "no-picture" }]);
    s.tv.tryAgain();
    await s.wait(0);
    // Not connected yet, so nothing can leave.
    s.change({ legOver: true });
    s.change({ legOver: false });
    expect(s.out.at(-1)).toBe(false);
    s.links.at(-1)!.up();
    s.change({ on: false });
    expect(s.out).toEqual([true, false, true, false, true, false]);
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
