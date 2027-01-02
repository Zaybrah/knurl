/** A phone and a computer that looks for it, with the server and the air between them played by the test. */
import { createHash } from "node:crypto";
import type { Frame } from "@knurl/detector-onnx";
import type { ClientMessageInput, Member, ServerMessage } from "@knurl/protocol";
import { fromFrameDetector, type DetectorEvent, type FrameResult } from "@knurl/protocol/detector";
import { segmentAt } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CountsHere, type ComputerLink } from "./computer";
import { ComputerForPhone, type PhoneLink } from "./phone";
import { saidText, whereSays } from "../components/ComputerPanel";
import { checked, sumOf } from "./talk";
import type { Who, WhyWho } from "./whoLooks";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
  vi.stubGlobal("sessionStorage", storage());
  sumsTake = () => 0;
  vi.stubGlobal("crypto", { subtle: { digest } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** In ms of the made-up time: the real ones take as long as the computer of the test likes. */
let sumsTake: (text: string) => number = () => 0;
async function digest(_: string, bytes: Uint8Array): Promise<ArrayBuffer> {
  const ms = sumsTake(new TextDecoder().decode(bytes));
  if (ms > 0) await new Promise((done) => setTimeout(done, ms));
  return new Uint8Array(createHash("sha256").update(bytes).digest()).buffer;
}
function storage(): Storage {
  const all = new Map<string, string>();
  return {
    getItem: (k: string) => all.get(k) ?? null,
    setItem: (k: string, v: string) => void all.set(k, v),
    removeItem: (k: string) => void all.delete(k),
  } as Storage;
}
async function pass(ms: number, step = 50): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await new Promise((done) => setImmediate(done));
  }
}

type Events = Parameters<NonNullable<ConstructorParameters<typeof ComputerForPhone>[0]["link"]>>[0];
const NAME = "n".repeat(43);

/** What is between the two. `quiet`: nothing of the computer comes through, and nobody says that it's gone. */
class Air {
  quiet = false;
  /** They can't reach each other. */
  isApart = false;
  /** In ms, for each message. */
  takes = () => 5;
  sent = { toComputer: 0, pictures: 0 };
  /** Something else than what the computer says. */
  changes: (text: string) => string = (text) => text;
  private offers = new Map<string, { phone: Events; computer?: Events; isOver: boolean }>();
  private n = 0;

  private later(work: () => void): void {
    setTimeout(work, this.takes());
  }
  readonly phone = (events: Events): PhoneLink => {
    const offer = `v=0\r\na=fingerprint:sha-256 AA:${++this.n}\r\n`;
    const line: { phone: Events; computer?: Events; isOver: boolean } = { phone: events, isOver: false };
    this.offers.set(offer, line);
    return {
      offer: () => Promise.resolve(offer),
      answered: () => {
        if (!this.isApart && line.computer)
          this.later(() => {
            line.computer!.up();
            events.up();
          });
        return Promise.resolve();
      },
      send: (data) => {
        this.sent.toComputer++;
        if (typeof data !== "string") this.sent.pictures++;
        // In their order, whatever each takes.
        if (!line.isOver) this.later(() => !line.isOver && line.computer?.heard(data));
      },
      close: () => void (line.isOver = true),
    };
  };
  readonly computer = (events: Events): ComputerLink => {
    let mine: { phone: Events; computer?: Events; isOver: boolean } | undefined;
    return {
      answer: (offer) => {
        mine = this.offers.get(offer)!;
        mine.computer = events;
        return Promise.resolve(`v=0\r\na=fingerprint:sha-256 BB:${++this.n}\r\n`);
      },
      send: (data) => {
        const line = mine!;
        if (!line.isOver && !this.quiet)
          this.later(() => !line.isOver && line.phone.heard(typeof data === "string" ? this.changes(data) : data));
      },
      close: () => {
        if (!mine || mine.isOver) return;
        mine.isOver = true;
        if (!this.quiet) this.later(() => mine!.phone.lost());
      },
    };
  };
}

interface Picture {
  darts: { x: number; y: number }[];
}
/** The board is so many pixels from the corner of the picture. */
const MIDDLE = 250;
const CORNERS = [1, 2, 3, 4].map((i) => ({ x: 10 * i, y: 10, confidence: 0.9 }));
const foundIn = ({ darts }: Picture) => ({
  calibration: CORNERS,
  tips: darts.map(({ x, y }) => ({ x: x + MIDDLE, y: y + MIDDLE, confidence: 0.9 })),
});

function room({ ms = 30, model = "m1", asked = null as number | null } = {}) {
  const air = new Air();
  const said: [Who, WhyWho][] = [];
  let looksTake = 40;
  let makes: (still: ArrayBuffer) => Promise<ArrayBuffer> = (still) => Promise.resolve(still);
  /** What happens around the chip's work there. */
  const chip: string[] = [];
  let keys = 0;
  const server = {
    isThere: true,
    testEvening: false,
    yes: false,
    offers: false,
    number: 47,
    asked: [] as string[],
    pair: () => {
      if (!server.yes || !server.offers || server.testEvening) return;
      const key = `key${++keys}`;
      phone.received({ type: "count.pair", with: "c-pc", name: NAME, key });
      pc.now.received({ type: "count.pair", with: "c-phone", name: NAME, key });
    },
    members: () => {
      const counts = server.offers && !server.testEvening ? { number: server.number, name: NAME } : undefined;
      const members: Member[] = [
        { clientId: "c-pc", role: "scoreboard", ...(counts && { counts }) },
        { clientId: "c-phone", role: "camera", ...(server.yes && { countedBy: { name: NAME, yes: true } }) },
      ];
      const m: ServerMessage = { type: "members", members, ...(server.testEvening && { testEvening: true }) };
      phone.received(m);
      pc.now.received(m);
    },
  };
  const phone = new ComputerForPhone({
    ...{ room: "ROOM22", asked, model: () => "m1", changed: (by, why) => said.push([by, why]), link: air.phone },
    picture: (picture) => makes(new TextEncoder().encode(JSON.stringify(picture)).buffer),
  });
  const fromPhone = (m: ClientMessageInput) => {
    if (!server.isThere) return;
    server.asked.push(m.type);
    if (m.type === "count.answer") {
      server.yes = m.yes;
      server.members();
      server.pair();
    } else if (m.type === "count.signal")
      pc.now.received({ type: "count.signal", from: "c-phone", data: m.data as never });
  };
  const fromPc = (m: ClientMessageInput) => {
    if (!server.isThere) return;
    if (m.type === "count.offer") {
      server.offers = m.state === "offers";
      if (server.offers)
        pc.now.received({ type: "count.offered", number: server.number, name: NAME, key: "k".repeat(43) });
      server.members();
      server.pair();
    } else if (m.type === "count.signal") phone.received({ type: "count.signal", from: "c-pc", data: m.data as never });
  };
  const computer = () =>
    new CountsHere({
      room: "ROOM22",
      start: () =>
        Promise.resolve({
          detector: {
            find: async (picture) => {
              await new Promise((done) => setTimeout(done, looksTake));
              return foundIn(picture as unknown as Picture);
            },
            dispose: () => Promise.resolve(),
          },
          chip: {
            during: async (work) => {
              chip.push("on");
              try {
                return await work();
              } finally {
                chip.push("off");
              }
            },
            close: () => void chip.push("closed"),
          },
          ...{ file: model, side: 640, ms },
        }),
      link: air.computer,
      open: (parts) =>
        Promise.resolve({
          ...(JSON.parse(
            new TextDecoder().decode(new Uint8Array(parts.flatMap((p) => [...new Uint8Array(p)]))),
          ) as object),
          close: () => undefined,
        } as unknown as ImageBitmap),
    });
  const pc = { now: computer() };
  const open = () => {
    pc.now.received({ type: "welcome", protocol: 4, room: "ROOM22", clientId: "c-pc", role: "scoreboard" });
    pc.now.connected(fromPc);
  };
  open();
  phone.connected(fromPhone);
  return {
    ...{ air, chip, said, server, phone, pc, fromPhone, fromPc },
    /** The page on the computer is closed and opened again. */
    reload: () => {
      pc.now.close();
      server.offers = false;
      pc.now = computer();
      open();
    },
    looksTake: (ms: number) => void (looksTake = ms),
    /** How the phone makes its pictures for the computer. */
    makes: (how: typeof makes) => void (makes = how),
    /** One look at an empty board, and who did it. */
    look: async (darts: Picture["darts"] = [], isEmpty = darts.length === 0) => {
      const there = phone.look(isEmpty);
      if (!there) return "phone";
      let found: Awaited<ReturnType<typeof there>> | undefined;
      void there({ darts } as unknown as Frame, { x: 0, y: 0, size: 640 }).then((f) => (found = f));
      for (let i = 0; i < 60 && found === undefined; i++) await pass(10, 10);
      return found ?? "late";
    },
  };
}
/** Somebody said yes, and they are connected. */
async function connected(o?: Parameters<typeof room>[0]) {
  const r = room(o);
  await pass(100);
  r.phone.answer(NAME, true);
  await pass(500);
  r.phone.playing("g");
  return r;
}

describe("before a yes", () => {
  it("nothing goes to the computer, and the phone asks about the number in its address", async () => {
    const r = room();
    await pass(1000);
    expect(r.phone.current()).toMatchObject({ asks: { name: NAME, number: 47 }, chosen: null, link: "none" });
    r.phone.playing("g");
    expect(await r.look()).toBe("phone");
    r.phone.answer(NAME, false);
    await pass(5000);
    expect(r.phone.current()).toMatchObject({ asks: null, chosen: null, said: { is: "no", number: 47 } });
    r.server.members();
    expect(r.phone.current().asks).toBeNull();
    expect(r.air.sent.toComputer).toBe(0);
  });

  /** The list, with these computers. */
  const list = (r: ReturnType<typeof room>, ...numbers: number[]) =>
    r.phone.received({
      type: "members",
      members: numbers.map((number) => ({
        ...{ clientId: `c-${number}`, role: "scoreboard" as const },
        counts: { number, name: String(number).repeat(20) },
      })),
    });
  const name = (number: number) => String(number).repeat(20);

  it("asks about one computer at a time, and not about another one while somebody reads the question", () => {
    const r = room();
    list(r, 12, 13);
    expect(r.phone.current().asks?.number).toBe(12);
    list(r, 11, 13, 12);
    expect(r.phone.current().asks?.number).toBe(12);
    // That one is gone. An answer that was on its way is for nobody.
    list(r, 13);
    expect(r.phone.current().asks?.number).toBe(13);
    r.server.asked = [];
    r.phone.answer(name(12), true);
    expect(r.phone.current().chosen).toBeNull();
    expect(r.server.asked).toEqual([]);
  });

  it("stops asking after three times no, but people can still choose one", () => {
    const r = room();
    // Otherwise it says who is really there.
    r.server.isThere = false;
    list(r, 11, 12, 13, 14);
    for (const number of [11, 12, 13]) r.phone.answer(name(number), false);
    expect(r.phone.current()).toMatchObject({ asks: null, said: { is: "no", number: 13 } });
    r.phone.answer(name(11), true);
    expect(r.phone.current().chosen).toEqual({ name: name(11), number: 11 });
  });

  it("the number behind the address goes first, also when it had a yes for another one", () => {
    const first = room();
    list(first, 11, 12);
    first.phone.answer(name(11), true);
    // The same tab, now with another number behind its address.
    const r = room({ asked: 12 });
    expect(r.phone.current().chosen?.name).toBe(name(11));
    list(r, 11);
    expect(r.phone.current().chosen).toEqual({ name: name(11), number: 11 });
    list(r, 11, 12);
    expect(r.phone.current()).toMatchObject({ chosen: null, asks: { number: 12 } });
    expect(sessionStorage.getItem("knurl.countedBy")).toBeNull();
    // Only once: later that number can be of somebody else.
    r.phone.answer(name(12), true);
    r.phone.received({
      ...{ type: "members" },
      members: [
        { clientId: "a", role: "scoreboard", counts: { number: 12, name: name(11) } },
        { clientId: "b", role: "scoreboard", counts: { number: 40, name: name(12) } },
      ],
    });
    expect(r.phone.current()).toMatchObject({ chosen: { name: name(12), number: 40 }, asks: null });
  });

  it("the number behind the address also goes before others that were there first", () => {
    const r = room({ asked: 12 });
    list(r, 11, 12);
    expect(r.phone.current().asks?.number).toBe(12);
  });

  it("says that the computer has enough phones, and that the two can't reach each other, with another try", async () => {
    const r = room();
    await pass(100);
    const calls: string[] = [];
    r.phone.connected((m) => {
      if (m.type === "count.signal") calls.push(m.data.call);
      else r.fromPhone(m);
    });
    r.phone.answer(NAME, true);
    await pass(100);
    const cant = { kind: "cant", call: calls[0]!, reason: "busy" } as const;
    r.phone.received({ type: "count.signal", from: "c-pc", data: cant });
    expect(whereSays(r.phone.current(), true)).toBe("Computer 47 can't count for more phones, so this phone counts.");
    r.phone.tryAgain();
    expect(r.phone.current().link).toBe("busy");

    const apart = room();
    apart.air.isApart = true;
    await pass(100);
    apart.phone.answer(NAME, true);
    await pass(9000);
    expect(whereSays(apart.phone.current(), false)).toContain("Can't reach computer 47");
    const before = apart.server.asked.length;
    apart.phone.tryAgain();
    expect(apart.phone.current().link).toBe("connecting");
    await pass(100);
    expect(apart.server.asked.length).toBe(before + 1);
  });

  it("choosing another one is a no to the one before", () => {
    const r = room();
    const answers: unknown[] = [];
    r.phone.connected((m) => answers.push(m));
    list(r, 11, 12);
    r.phone.answer(name(11), true);
    r.phone.answer(name(12), true);
    expect(answers).toEqual([
      { type: "count.answer", name: name(11), yes: true },
      { type: "count.answer", name: name(11), yes: false },
      { type: "count.answer", name: name(12), yes: true },
    ]);
    expect(r.phone.current().chosen?.number).toBe(12);
  });

  it("a no to another one leaves the yes as it is, also for the server, which keeps one answer", () => {
    const r = room();
    const answers: unknown[] = [];
    const send = (m: ClientMessageInput) => answers.push(m);
    r.phone.connected(send);
    list(r, 11, 12);
    r.phone.answer(name(11), true);
    const before = r.phone.current();
    r.phone.answer(name(12), false);
    expect(r.phone.current()).toEqual(before);
    r.phone.connected(send);
    const yes = { type: "count.answer", name: name(11), yes: true };
    expect(answers).toEqual([yes, yes]);
  });

  it("says after 20 seconds that a computer without any answer can't be reached, and asks the server again", async () => {
    const r = room();
    const answers: unknown[] = [];
    r.phone.connected((m) => answers.push(m));
    list(r, 11);
    r.phone.answer(name(11), true);
    await pass(19_000);
    expect(saidText(r.phone.current())).toBe("Connecting to computer 11…");
    await pass(2000);
    expect(saidText(r.phone.current())).toContain("Can't reach computer 11, so this phone counts.");
    await pass(10_000);
    // What helps to aim is there again.
    expect(saidText(r.phone.current())).toBeNull();
    r.phone.tryAgain();
    expect(r.phone.current().link).toBe("connecting");
    expect(answers).toHaveLength(2);
    await pass(21_000);
    expect(r.phone.current().link).toBe("unreachable");
    // And there it is after all.
    r.phone.received({ type: "count.pair", with: "c-11", name: name(11), key: "key" });
    expect(r.phone.current().link).toBe("connecting");
  });

  it("has no number of the chosen one after a reload, until that is there", () => {
    sessionStorage.setItem("knurl.countedBy", JSON.stringify({ room: "ROOM22", name: name(11) }));
    const r = room();
    list(r, 12);
    expect(whereSays(r.phone.current(), true)).toBe("The computer you chose isn't there, so this phone counts.");
    expect(r.phone.current().asks).toBeNull();
    list(r, 12, 11);
    expect(whereSays(r.phone.current(), true)).toBe("Connecting to computer 11…");
  });
});

describe("after a yes", () => {
  it("the computer looks during a game, and what it finds is in pixels of the phone's picture", async () => {
    const r = await connected();
    expect(r.phone.current()).toMatchObject({ chosen: { name: NAME, number: 47 }, link: "ready" });
    const there = r.phone.look(true)!;
    let found: Awaited<ReturnType<typeof there>> = null;
    void there({ darts: [{ x: 70, y: 70 }] } as unknown as Frame, { x: 100, y: 50, size: 1280 }).then(
      (f) => (found = f),
    );
    await pass(200, 10);
    // The square was sent in half its size.
    expect(found!.tips).toEqual([{ x: 740, y: 690, confidence: 0.9 }]);
    expect(found!.far.look).toBeCloseTo(40, -1);
    r.phone.playing(null);
    expect(await r.look()).toBe("phone");
    expect(r.said.at(-1)).toEqual(["phone", "over"]);
  });

  // First the computer makes its own sum, and then the phone checks it.
  it.each([1, 2])("each knows who the other is, also when sum %i of the computer takes long", async (slow) => {
    const r = room();
    await pass(100);
    let n = 0;
    sumsTake = (text) => (text.includes("computer") && ++n === slow ? 100 : 1);
    r.phone.answer(NAME, true);
    await pass(1000);
    expect(n).toBe(2);
    expect(r.phone.current()).toMatchObject({ chosen: { name: NAME, number: 47 }, link: "ready" });
  });

  it("the way around a late chip is used while it looks, and only then", async () => {
    const r = await connected();
    expect(r.chip).toEqual([]);
    await r.look();
    expect(r.chip).toEqual(["on", "off"]);
    r.pc.now.close();
    expect(r.chip.at(-1)).toBe("closed");
  });

  it("who hasn't shown yet that it has the key gets no look, and can't take the yes away", async () => {
    const r = room();
    const first = (text: string) => (text.includes('"computer"') ? '{"is":"stops"}' : text);
    r.air.changes = first;
    await pass(100);
    r.phone.answer(NAME, true);
    await pass(300);
    expect(r.phone.current()).toMatchObject({ chosen: { name: NAME }, link: "connecting" });
    // And a phone that sends a picture before it says who it is.
    const heard: unknown[] = [];
    const line = r.air.phone({ up: () => undefined, heard: (d) => heard.push(d), lost: () => undefined });
    const sdp = await line.offer();
    const call = "abcdefghij";
    r.pc.now.received({ type: "count.signal", from: "c-phone", data: { kind: "offer", call, sdp } });
    await pass(100);
    await line.answered("");
    await pass(100);
    const bytes = new TextEncoder().encode('{"darts":[]}').buffer;
    line.send(JSON.stringify({ is: "still", n: 1, bytes: bytes.byteLength, side: 640 }));
    line.send(bytes);
    await pass(500);
    expect(r.pc.now.current()).toMatchObject({ looks: 0, phones: 0 });
    expect(r.chip).toEqual([]);
    expect(heard.some((d) => String(d).includes("found"))).toBe(false);
    // And not with another sum either.
    line.send(JSON.stringify({ is: "phone", sum: "0".repeat(64) }));
    await pass(100);
    line.send(JSON.stringify({ is: "still", n: 2, bytes: bytes.byteLength, side: 640 }));
    line.send(bytes);
    await pass(500);
    expect(r.pc.now.current().looks).toBe(0);
    expect(heard.some((d) => String(d).includes("ready"))).toBe(false);
  });

  it("a phone that vanishes without a word gives its place back", async () => {
    const r = await connected();
    r.phone.close();
    await pass(20_000);
    expect(r.pc.now.current().phones).toBe(1);
    await pass(20_000);
    expect(r.pc.now.current().phones).toBe(0);
  });

  it("a third phone hears that the computer has enough work", async () => {
    const r = await connected();
    const said: ClientMessageInput[] = [];
    r.pc.now.connected((m) => said.push(m));
    for (const from of ["c-2", "c-3"]) {
      r.pc.now.received({ type: "count.pair", with: from, name: NAME, key: "key" });
      const sdp = await r.air.phone({ up: () => undefined, heard: () => undefined, lost: () => undefined }).offer();
      const call = `call-${from}`;
      r.pc.now.received({ type: "count.signal", from, data: { kind: "offer", call, sdp } });
    }
    await pass(100);
    const answers = said.flatMap((m) => (m.type === "count.signal" ? [[m.to, m.data.kind]] : []));
    expect(answers.sort()).toEqual([
      ["c-2", "answer"],
      ["c-3", "cant"],
    ]);
  });

  it("the computer knows that it counts, for as long as pictures come", async () => {
    const r = await connected();
    // They have been connected for longer than it takes to say that they can't reach each other.
    await pass(15_000);
    expect(r.pc.now.current()).toMatchObject({ yes: 1, phones: 1, counting: 0, isApart: false });
    await r.look();
    expect(r.pc.now.current().counting).toBe(1);
    await pass(4000);
    expect(r.pc.now.current().counting).toBe(0);
  });

  it("the phone never draws a small square larger", async () => {
    const r = await connected();
    const sides: number[] = [];
    Object.assign((r.phone as unknown as { o: object }).o, {
      picture: (_: Frame, __: object, side: number) => {
        sides.push(side);
        return Promise.resolve(new TextEncoder().encode('{"darts":[]}').buffer);
      },
    });
    void r.phone.look(true)!({} as Frame, { x: 0, y: 0, size: 602.4 });
    await pass(200);
    expect(sides).toEqual([602]);
  });

  it("nothing goes out between two games, and one look at a time is asked for", async () => {
    const r = await connected();
    r.phone.playing(null);
    for (let i = 0; i < 20; i++) expect(await r.look()).toBe("phone");
    expect(r.air.sent.pictures).toBe(0);
  });

  it("a late answer is a look for the phone, and isn't taken for the next one", async () => {
    const r = await connected();
    expect(await r.look()).toMatchObject({ tips: [] });
    r.looksTake(520);
    expect(await r.look()).toBe("late");
    r.looksTake(40);
    // The answer about the empty board comes now, before the one about this picture.
    expect(await r.look([{ x: 1, y: 2 }], false)).toMatchObject({ tips: [{ x: 251, y: 252 }] });
    expect(r.phone.current().by).toBe("computer");
  });

  it("the rest of a look goes to the phone when that took over in the middle of it", async () => {
    const r = await connected();
    r.looksTake(2000);
    const there = r.phone.look(true)!;
    const found: unknown[] = [];
    const looks = (async () => {
      for (let i = 0; i < 3; i++) found.push(await there({ darts: [] } as unknown as Frame, { x: 0, y: 0, size: 640 }));
    })();
    await pass(1300, 10);
    await looks;
    expect(found).toEqual([null, null, null]);
    expect(r.air.sent.pictures).toBe(2);
  });

  it("the phone goes on with a good connection when the two are brought together again", async () => {
    const r = await connected();
    r.server.pair();
    expect(await r.look()).toMatchObject({ tips: [] });
  });

  it("goes on without the server, and after a reload of the phone's page", async () => {
    const r = await connected();
    r.server.isThere = false;
    r.phone.connected(null);
    r.pc.now.connected(null);
    await pass(20_000);
    expect(await r.look()).toMatchObject({ tips: [] });
    const again = new ComputerForPhone({ room: "ROOM22", asked: null, model: () => "m1" });
    expect(again.current().chosen?.name).toBe(NAME);
    expect(new ComputerForPhone({ room: "OTHER2", asked: null, model: () => "m1" }).current().chosen).toBeNull();
  });

  it("says for ten seconds how it went, and first that it connects", async () => {
    const r = room();
    await pass(100);
    r.server.isThere = false;
    r.phone.answer(NAME, true);
    await pass(15_000);
    expect(saidText(r.phone.current())).toBe("Connecting to computer 47…");
    r.server.isThere = true;
    r.phone.connected(r.fromPhone);
    await pass(500);
    expect(saidText(r.phone.current())).toContain("Computer 47 counts during games. If it stops");
    await pass(8000);
    expect(r.phone.current().said).not.toBeNull();
    await pass(3000);
    expect(saidText(r.phone.current())).toBeNull();
  });

  it("the reason of before is over in the next game", async () => {
    const r = await connected();
    r.looksTake(2000);
    for (let i = 0; i < 3; i++) {
      await r.look();
      await r.look();
      r.looksTake(40);
      await pass(3000);
      if (i < 2) r.looksTake(2000);
    }
    expect(whereSays(r.phone.current(), true)).toContain("kept dropping out");
    // Also when it's gone altogether by now.
    expect(whereSays({ ...r.phone.current(), link: "gone" }, true)).toContain("until the next game");
    expect(whereSays({ ...r.phone.current(), link: "gone" }, false)).toContain("It goes back when");
    r.phone.playing("g2");
    await r.look([{ x: 1, y: 2 }], false);
    expect(whereSays(r.phone.current(), true)).toContain("once the board is empty");
  });

  it("another model on the computer doesn't look", async () => {
    const r = await connected({ model: "m2" });
    expect(r.phone.current().link).toBe("another-model");
    expect(await r.look()).toBe("phone");
    expect(r.air.sent.pictures).toBe(0);
  });
});

describe("when the phone can't make the picture for the computer", () => {
  it.each([
    ["at once", () => Promise.reject(new Error("no memory")), 0],
    ["never", () => new Promise<ArrayBuffer>(() => undefined), 500],
  ])("it looks itself, and goes on alone after two: %s", async (_, makes, ms) => {
    const r = await connected();
    await r.look();
    const sent = r.air.sent.pictures;
    r.makes(makes);
    for (let i = 0; i < 2; i++) {
      const began = performance.now();
      expect(await r.look()).toBe("late");
      expect(performance.now() - began).toBeLessThanOrEqual(ms + 20);
    }
    expect(await r.look([{ x: 1, y: 2 }], false)).toBe("phone");
    expect(r.said.at(-1)).toEqual(["phone", "gone"]);
    expect(r.air.sent.pictures).toBe(sent);
  });

  it("sends nothing that was made too late, and the time begins when the picture is taken", async () => {
    const r = await connected();
    r.makes((still) => new Promise((done) => setTimeout(() => done(still), 600)));
    expect(await r.look()).toBe("late");
    await pass(300);
    expect(r.air.sent.pictures).toBe(0);
    // In time by itself, and not with the look.
    r.makes((still) => new Promise((done) => setTimeout(() => done(still), 300)));
    r.looksTake(300);
    expect(await r.look()).toBe("late");
  });

  it("makes them all on one canvas, and lets go of it after the game", async () => {
    const made: { width: number; height: number }[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const canvas = {
          ...{ width: 0, height: 0 },
          getContext: () => ({ fillRect: () => undefined, drawImage: () => undefined }),
          toBlob: (done: (b: Blob) => void) => done(new Blob(['{"darts":[]}'])),
        };
        made.push(canvas);
        return canvas;
      },
    });
    const r = await connected();
    Object.assign((r.phone as unknown as { o: object }).o, { picture: undefined });
    for (let i = 0; i < 3; i++) expect(await r.look()).toMatchObject({ tips: [] });
    expect(made).toMatchObject([{ width: 640, height: 640 }]);
    r.phone.playing(null);
    expect(made).toMatchObject([{ width: 0, height: 0 }]);
    r.phone.playing("g2");
    await r.look();
    expect(made).toMatchObject([{ width: 0 }, { width: 640 }]);
    r.phone.onPhone();
    expect(made[1]).toMatchObject({ width: 0 });
  });
});

describe("when the computer goes away", () => {
  it("without a word: the phone looks after two late answers, and connects again by itself", async () => {
    const r = await connected();
    await r.look();
    r.air.quiet = true;
    expect([await r.look(), await r.look(), await r.look()]).toEqual(["late", "late", "phone"]);
    expect(r.said.at(-1)).toEqual(["phone", "gone"]);
    await pass(15_000);
    expect(r.phone.current().link).not.toBe("ready");
    expect(await r.look()).toBe("phone");
    r.air.quiet = false;
    await pass(40_000);
    expect(r.phone.current().link).toBe("ready");
    expect(await r.look()).toMatchObject({ tips: [] });
  });

  it("without a word while the camera stood still: nothing is sent to it", async () => {
    const r = await connected();
    r.air.quiet = true;
    await pass(4000);
    expect(await r.look()).toBe("phone");
    expect(r.air.sent.pictures).toBe(0);
  });

  it("and is back, but slow: the phone goes on until it answers in time", async () => {
    const r = await connected();
    r.looksTake(2000);
    expect([await r.look(), await r.look()]).toEqual(["late", "late"]);
    r.looksTake(40);
    r.air.takes = () => 300;
    await pass(5000);
    expect(await r.look()).toBe("phone");
    r.air.takes = () => 5;
    await pass(3000);
    expect(await r.look()).toMatchObject({ tips: [] });
  });

  it("and its page comes back: with the same yes, without a question", async () => {
    const r = await connected();
    await r.look();
    r.reload();
    await pass(1500);
    expect(r.phone.current()).toMatchObject({ asks: null, chosen: { name: NAME }, link: "ready" });
    expect(await r.look()).toMatchObject({ tips: [] });
  });

  it("in the middle of a look: that look is for the phone at once", async () => {
    const r = await connected();
    await r.look();
    r.looksTake(400);
    let isDone = false;
    const look = r.look().then((by) => ((isDone = true), by));
    await pass(60, 10);
    r.pc.now.close();
    await pass(60, 10);
    expect(isDone).toBe(true);
    expect(await look).toBe("late");
  });

  it("because somebody presses stop there: the choice is off, and a new offer is a new question", async () => {
    const r = await connected();
    await r.look();
    r.pc.now.stop();
    await pass(200);
    expect(r.phone.current()).toMatchObject({ chosen: null, asks: null, by: "phone", link: "none", stopped: 47 });
    expect(sessionStorage.getItem("knurl.countedBy")).toBeNull();
    r.reload();
    await pass(500);
    expect(r.phone.current()).toMatchObject({ chosen: null, asks: { number: 47 } });
  });

  it("because somebody at the phone wants that: nothing goes out any more", async () => {
    const r = await connected();
    await r.look();
    r.phone.onPhone();
    const before = r.air.sent.toComputer;
    await pass(5000);
    expect(await r.look()).toBe("phone");
    expect(r.air.sent.toComputer).toBe(before);
    expect(r.server.yes).toBe(false);
  });

  it("another tab took its place: it stops, and the phone keeps its yes for that one", async () => {
    const r = await connected();
    // The list without its name.
    r.pc.now.received({ type: "members", members: [{ clientId: "c-pc", role: "scoreboard" }] });
    await pass(200);
    expect(r.pc.now.current()).toMatchObject({ is: "taken", phones: 0 });
    expect(r.phone.current().chosen?.name).toBe(NAME);
  });

  it("a test evening or a new connection to the server isn't that", async () => {
    const r = await connected();
    r.server.testEvening = true;
    r.server.members();
    expect(r.pc.now.current().is).toBe("offers");
    r.server.testEvening = false;
    r.pc.now.connected(null);
    r.pc.now.received({ type: "welcome", protocol: 4, room: "ROOM22", clientId: "c-new", role: "scoreboard" });
    r.pc.now.received({ type: "members", members: [{ clientId: "c-new", role: "scoreboard" }] });
    expect(r.pc.now.current().is).toBe("offers");
  });

  it("tries again later each time when they can't reach each other, and says so", async () => {
    const r = room();
    r.air.isApart = true;
    await pass(100);
    r.phone.answer(NAME, true);
    const tries = () => r.server.asked.filter((t) => t === "count.signal").length;
    await pass(9000);
    expect(r.phone.current().link).toBe("unreachable");
    await pass(51_000);
    const first = tries();
    expect(first).toBeLessThanOrEqual(5);
    await pass(240_000, 500);
    // The picture on the TV has the same 20 a minute.
    expect(tries() - first).toBeLessThanOrEqual(6);
  });
});

describe("who they are", () => {
  const sdp = { offer: "a=fingerprint:sha-256 aa:01\r\n", answer: "a=fingerprint:sha-256 BB:02\r\n" };
  it("is shown by a sum that is only right for this key, this connection and this end", async () => {
    const right = await sumOf("computer", "key", sdp);
    expect(right).toBe(await sumOf("computer", "key", { ...sdp, offer: "v=0\r\na=fingerprint:sha-256 AA:01\r\n" }));
    for (const other of [
      await sumOf("phone", "key", sdp),
      await sumOf("computer", "other", sdp),
      await sumOf("computer", "key", { ...sdp, answer: "a=fingerprint:sha-256 BB:03\r\n" }),
      await sumOf("computer", "key", { ...sdp, offer: "a=fingerprint:sha-256 AA:04\r\n" }),
    ])
      expect(other).not.toBe(right);
    await expect(sumOf("phone", "key", { offer: "v=0", answer: "v=0" })).rejects.toThrow("fingerprint");
  });

  it("no picture goes to one that gives another sum, or none", async () => {
    for (const changes of [
      (text: string) => text.replace(/"sum":"./, '"sum":"x'),
      (text: string) => text.replace('"is":"computer"', '"is":"?"'),
    ]) {
      const r = room();
      r.air.changes = changes;
      await pass(100);
      r.phone.answer(NAME, true);
      r.phone.playing("g");
      for (let i = 0; i < 20; i++) {
        await pass(1000);
        expect(await r.look()).toBe("phone");
      }
      expect(r.air.sent.pictures).toBe(0);
    }
  });

  it("the computer looks at nothing of a phone that gives another sum", async () => {
    const r = room();
    await pass(100);
    const { send } = r.air.phone({ up: () => undefined, heard: () => undefined, lost: () => undefined });
    expect(send).toBeTypeOf("function");
    // The phone has another key than the computer.
    r.server.pair = () => {
      r.phone.received({ type: "count.pair", with: "c-pc", name: NAME, key: "one" });
      r.pc.now.received({ type: "count.pair", with: "c-phone", name: NAME, key: "two" });
    };
    r.phone.answer(NAME, true);
    await pass(3000);
    expect(r.pc.now.current().phones).toBe(0);
    expect(r.phone.current().link).not.toBe("ready");
  });
});

describe("what the computer says it found", () => {
  const good = { calibration: CORNERS, tips: [{ x: 1, y: 2, confidence: 0.5 }] };
  it("is only taken when that can be so", () => {
    expect(checked({ ...good, more: 1 } as never, 640)).toEqual(good);
    const odd = { x: 1, y: 2, confidence: 0.5 };
    for (const bad of [
      { ...good, calibration: CORNERS.slice(1) },
      { ...good, calibration: null },
      { ...good, tips: Array.from({ length: 21 }, () => odd) },
      ...[{ x: 700 }, { y: -40 }, { x: NaN }, { x: "1" }, { confidence: 2 }, { confidence: undefined }].map((p) => ({
        ...good,
        tips: [{ ...odd, ...p }],
      })),
    ])
      expect(checked(bad, 640), JSON.stringify(bad).slice(0, 80)).toBeNull();
  });
  it("counts as no answer otherwise", async () => {
    const r = await connected();
    await r.look();
    r.air.changes = (text) => text.replace('"tips":[', '"tips":[{"x":9999,"y":1,"confidence":1},');
    expect(await r.look([{ x: 1, y: 1 }], false)).toBe("late");
  });
});

describe("made-up evenings", () => {
  /** Turns of three darts at random moments, while the computer and the air do what they like. */
  async function evening(seed: number, isHelped = true) {
    let s = seed * 7919 + 1;
    const random = () => (s = (s * 48_271) % 2_147_483_647) / 2_147_483_647;
    const between = (from: number, to: number) => from + random() * (to - from);
    const r = isHelped ? await connected() : null;
    let darts: Picture["darts"] = [];
    const thrown: string[] = [];
    const seen: string[] = [];
    let empty = 0;
    let far = 0;
    const model = fromFrameDetector<{ paused: boolean }>({
      ...{ id: "m", label: "M" },
      detector: {
        detect: async () => {
          const picture = { darts: [...darts] };
          const there = r?.phone.look(empty >= 3);
          let found = there ? await there(picture as unknown as Frame, { x: 0, y: 0, size: 640 }) : null;
          if (found) far++;
          else {
            await new Promise((done) => setTimeout(done, 80));
            found = { ...foundIn(picture), far: { make: 0, send: 0, open: 0, look: 0 } };
          }
          empty = found.tips.length === 0 ? empty + 1 : 0;
          const result: FrameResult = {
            boardFound: true,
            darts: found.tips.map(({ x, y, confidence }) => {
              const [boardX, boardY] = [x - MIDDLE, y - MIDDLE];
              return { boardX, boardY, segment: segmentAt(boardX, boardY), confidence };
            }),
          };
          return result;
        },
      },
    });
    const ending = new AbortController();
    const emit = (e: DetectorEvent) => {
      if (e.type === "dart") seen.push(`${Math.round(e.dart.x!)},${Math.round(e.dart.y!)}`);
      if (e.type === "takeout") seen.push("out");
    };
    await model.start({ video: { paused: false }, emit, signal: ending.signal });
    await pass(1000);
    const calm = 1700 * (1 + (seed % 6) * 3);
    /** What goes wrong, while people just play on. Less often in some evenings. */
    const trouble = r
      ? setInterval(() => {
          const what = random();
          if (what < 0.2) r.air.quiet = !r.air.quiet;
          else if (what < 0.3) r.reload();
          else if (what < 0.45) r.looksTake(between(30, 800));
          else if (what < 0.6) r.looksTake(40);
          else if (what < 0.7) {
            const ms = between(1, 300);
            r.air.takes = () => ms;
          } else if (what < 0.9) {
            r.air.takes = () => 5;
            r.air.quiet = false;
            r.makes((still) => Promise.resolve(still));
          } else if (what < 0.95) r.makes(() => Promise.reject(new Error("no memory")));
          else r.makes(() => new Promise(() => undefined));
        }, calm)
      : undefined;
    for (let turn = 0; turn < 12; turn++) {
      for (let dart = 0; dart < 3; dart++) {
        // Never two at one place: then no camera can tell them apart.
        const at = { x: -120 + 60 * dart + Math.round(between(0, 20)), y: Math.round(between(-120, 120)) };
        darts = [...darts, at];
        thrown.push(`${at.x},${at.y}`);
        await pass(between(2500, 4000));
      }
      darts = [];
      thrown.push("out");
      await pass(between(2500, 4000));
      if (turn === 6) r?.phone.playing("g2");
    }
    clearInterval(trouble);
    ending.abort();
    r?.phone.close();
    r?.pc.now.close();
    return { thrown, seen, far, changes: r?.said.length ?? 0 };
  }

  it("count every dart once, whatever the computer does", async () => {
    const all = { far: 0, changes: 0 };
    for (let seed = 1; seed <= 25; seed++) {
      const { thrown, seen, far, changes } = await evening(seed);
      expect(seen, `evening ${seed}`).toEqual(thrown);
      all.far += far;
      all.changes += changes;
    }
    // Otherwise this says nothing.
    expect(all.far).toBeGreaterThan(2000);
    expect(all.changes).toBeGreaterThan(100);
  }, 120_000);

  it("are the same without a computer", async () => {
    const { thrown, seen } = await evening(3, false);
    expect(seen).toEqual(thrown);
  }, 30_000);
});
