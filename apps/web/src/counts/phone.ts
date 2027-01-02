import type { Crop, FarTimes, Found, Frame, LookThere } from "@knurl/detector-onnx";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import { fromPhone, partsOf } from "../computerTest/link";
import { savedYes, saveYes } from "./savedYes";
import { checked, sumOf, type FromComputer, type FromPhone } from "./talk";
import { mayLook } from "./whichModels";
import { WhoLooks, type Who, type WhyWho } from "./whoLooks";

/** An answer that takes longer is too late for a dart. */
export const LATE_MS = 500;
/** Every second it asks whether the computer is there. */
const PING_MS = 1000;
/** After so many without a word it connects again. Not in time: a page that nobody sees can stand still. */
const MOST_SILENT = 10;
/** Without the sum of the key, 5. */
const MOST_UNKNOWN = 5;
/** And this soon after the last word, it may look. */
const READY_SILENT = 2;
const TRY_MS = 8000;
/** Then it waits longer each time: the picture on the TV has the same limit for its messages. */
const PAUSES_MS = [1000, 2000, 5000, 15_000, 30_000, 60_000];
/** A connection that lasted this long was a good one. */
const GOOD_MS = 30_000;
const QUALITY = 0.9;
/** So often somebody says no, and then it doesn't ask any more: everybody with the room code can offer a computer. */
const MOST_NOS = 3;
/** How long what it says after an answer stays. */
const SAID_MS = 10_000;
/** After a yes without any answer of the computer. */
const PATIENCE_MS = 20_000;

type Answer = Found & { open: number; look: number };
/** The straight connection, as fromPhone() makes it. */
export type PhoneLink = ReturnType<typeof fromPhone>;
export interface ComputerOptions {
  room: string;
  /** The number behind the address, if any: then the page asks about that computer first. */
  asked: number | null;
  /** The model that runs on this phone now. */
  model: () => string;
  /** Who looks from now on, for the log. */
  changed?: (by: Who, why: WhyWho) => void;
  link?: typeof fromPhone;
  /** The square of the picture as a file. */
  picture?: (picture: Frame, crop: Crop, side: number) => Promise<ArrayBuffer>;
  now?: () => number;
}
/** `name`: fixed for that tab. Its number is what people see, and can change when the server starts again. */
export interface Computer {
  name: string;
  number: number;
}
export interface ComputerState {
  /** Those in the room that offer to look. */
  offers: Computer[];
  /** One in the room can do it, and nobody has pressed for it there. */
  canOffer: boolean;
  /** About which one the phone asks now. */
  asks: Computer | null;
  /** The one that somebody said yes to. It keeps its number while it's gone. Null: not seen since the page opened. */
  chosen: { name: string; number: number | null } | null;
  /** What somebody just answered, for a moment. */
  said: { is: "yes" | "no"; number: number } | null;
  /** The number of the computer on which somebody stopped it, until somebody chooses again. */
  stopped: number | null;
  /** `gone`: it was there. `busy`: it looks for other phones. */
  link: "none" | "connecting" | "unreachable" | "gone" | "busy" | "ready" | "another-model";
  by: Who;
  why: WhyWho;
}

interface Try {
  link: PhoneLink;
  call: string;
  key: string;
  offer: string;
  answer: string;
  isUp: boolean;
  isProven: boolean;
  /** What its model can use. Null: it can't look. */
  side: number | null;
  /** One message after another: checking a sum takes a moment, and the next message can be there by then. */
  heard: Promise<void>;
  silent: number;
  /** When the last ping went, and whether one was answered in time since the computer last dropped out. */
  pinged: number;
  isInTime: boolean;
  readyAt: number;
}

/**
 * The computer that looks for this phone. It only looks: what it finds is as good as what this phone's own model finds, and the
 * phone goes on with that. When it doesn't answer in time, the phone looks itself, at the same picture.
 */
export class ComputerForPhone {
  private state: ComputerState = {
    ...{
      offers: [],
      canOffer: false,
      asks: null,
      chosen: null,
      said: null,
      stopped: null,
      link: "none",
      by: "phone",
      why: "over",
    },
  };
  private readonly listeners = new Set<() => void>();
  private readonly who: WhoLooks;
  private readonly stills = new Stills();
  private send: ((m: ClientMessageInput) => void) | null = null;
  /** The number behind the address, until that one is there. */
  private asked: number | null;
  private readonly refused = new Set<string>();
  private nos = 0;
  private says: ReturnType<typeof setTimeout> | undefined;
  private patience: ReturnType<typeof setTimeout> | undefined;
  /** The one that is chosen was connected before. */
  private wasThere = false;
  private game: string | null = null;
  private pair: { with: string; key: string } | null = null;
  private at: Try | null = null;
  private tries = 0;
  private nextTry: ReturnType<typeof setTimeout> | undefined;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private n = 0;
  private gets: { n: number; done: (a: Answer | null) => void } | null = null;
  private readonly now: () => number;

  constructor(private readonly o: ComputerOptions) {
    this.now = o.now ?? (() => performance.now());
    this.who = new WhoLooks((by, why) => {
      if (by === "phone" && this.at) this.at.isInTime = false;
      this.tell({ by, why });
      o.changed?.(by, why);
    });
    this.asked = o.asked;
    const name = savedYes(o.room);
    if (name !== null) this.tell({ chosen: { name, number: null }, link: "connecting" });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): ComputerState => this.state;

  /** `send`: null while there is no connection to the room. What is connected to the computer goes on without it. */
  connected(send: ((m: ClientMessageInput) => void) | null): void {
    this.send = send;
    // The server keeps nothing of it.
    const { chosen } = this.state;
    if (chosen) this.say({ type: "count.answer", name: chosen.name, yes: true });
  }

  /** `game`: the one in which this phone's camera counts, or null. Only then pictures go out. */
  playing(game: string | null): void {
    this.game = game;
    if (game === null) this.stills.clear();
  }

  received(m: ServerMessage): void {
    if (m.type === "members") this.seen(m);
    else if (m.type === "count.pair" && m.name === this.state.chosen?.name) {
      this.pair = { with: m.with, key: m.key };
      this.tries = 0;
      // The computer can have lost the server, and not this phone.
      if (this.isReady()) return;
      if (this.state.link === "unreachable") this.tell({ link: "connecting" });
      this.connect();
    } else if (m.type === "count.signal" && m.from === this.pair?.with && m.data.call === this.at?.call) {
      if (m.data.kind === "answer") void this.answered(this.at, m.data.sdp);
      else if (m.data.kind === "cant") this.drop("busy");
    }
  }

  private seen({ members }: Extract<ServerMessage, { type: "members" }>): void {
    const offers = members.flatMap(({ counts: c }) =>
      c?.name && c.number ? [{ name: c.name, number: c.number }] : [],
    );
    const asked = offers.find((c) => c.number === this.asked);
    if (asked) {
      // Only once: after the server started again this number can be of another computer.
      this.asked = null;
      if (this.state.chosen && this.state.chosen.name !== asked.name) this.onPhone();
    }
    const { chosen } = this.state;
    const number = offers.find((c) => c.name === chosen?.name)?.number;
    this.tell({
      offers,
      canOffer: members.some((o) => o.counts && !o.counts.name),
      asks: this.question(offers, asked),
      ...(chosen && number && { chosen: { ...chosen, number } }),
    });
  }
  /** One at a time, and the one that it asks about stays: an answer must never be about another one. */
  private question(offers: Computer[], first?: Computer): Computer | null {
    if (this.state.chosen || this.nos >= MOST_NOS) return null;
    const open = offers.filter((c) => !this.refused.has(c.name));
    return first ?? open.find((c) => c.name === this.state.asks?.name) ?? open[0] ?? null;
  }

  /** What somebody at this phone says about a computer. Nothing goes to it before a yes. */
  answer(name: string, yes: boolean): void {
    const it = this.state.offers.find((c) => c.name === name);
    if (!it) return;
    if (!yes) {
      this.refused.add(name);
      // The server keeps one answer of each phone, and that's the yes to the other one.
      if (this.state.chosen) return;
      this.nos++;
      this.say({ type: "count.answer", name, yes });
      return this.tell({ asks: this.question(this.state.offers), said: { is: "no", number: it.number } });
    }
    if (this.state.chosen && this.state.chosen.name !== name) this.onPhone();
    saveYes(this.o.room, name);
    this.wasThere = false;
    const said = { is: "yes" as const, number: it.number };
    this.tell({ chosen: it, asks: null, stopped: null, said, link: "connecting" });
    this.say({ type: "count.answer", name, yes });
  }
  /** From now on this phone looks by itself. The same computer isn't a question again, but people can still choose it. */
  onPhone(): void {
    const { chosen } = this.state;
    if (!chosen) return this.tell({ stopped: null });
    this.refused.add(chosen.name);
    saveYes(this.o.room, null);
    this.say({ type: "count.answer", name: chosen.name, yes: false });
    this.who.off();
    this.pair = null;
    this.end();
    this.tell({ chosen: null, said: null, stopped: null, link: "none" });
  }
  /** Somebody presses for it, after they couldn't reach each other. */
  tryAgain(): void {
    if (this.state.link !== "unreachable") return;
    this.tries = 0;
    this.tell({ link: "connecting" });
    const { chosen } = this.state;
    if (this.pair) this.connect();
    else if (chosen) this.say({ type: "count.answer", name: chosen.name, yes: true });
  }

  /** Before each look at a picture. Undefined: this phone looks itself. */
  look(isEmpty: boolean): LookThere | undefined {
    const who = this.who.next(
      { game: this.game, isReady: this.isReady(), isInTime: this.at?.isInTime ?? false, isEmpty },
      this.now(),
    );
    // Also when only the reason changed: a next game begins anew.
    if (this.state.why !== this.who.why) this.tell({ why: this.who.why });
    return who === "computer" ? (picture, crop) => this.askFor(picture, crop) : undefined;
  }

  close(): void {
    clearTimeout(this.says);
    clearTimeout(this.patience);
    this.end();
    this.listeners.clear();
  }

  private isReady(): boolean {
    return this.at !== null && this.at.isProven && this.at.side !== null && this.at.silent <= READY_SILENT;
  }

  private async askFor(picture: Frame, crop: Crop): Promise<(Found & { far: FarTimes }) | null> {
    const { at } = this;
    // It changed since this look began.
    if (this.who.by !== "computer" || !at?.side) return null;
    const began = this.now();
    // Never more than the picture has.
    const side = Math.max(1, Math.min(at.side, Math.round(crop.size)));
    const n = ++this.n;
    let made = began;
    // From here on: a phone that is short of memory can take long to make the picture, or not make it at all.
    const answer = new Promise<Answer | null>((done) => {
      const late = setTimeout(() => done(null), LATE_MS);
      this.gets = { n, done: (a) => (clearTimeout(late), done(a)) };
    });
    const isWanted = () => this.gets?.n === n;
    (this.o.picture ?? this.stills.of)(picture, crop, side)
      .then((bytes) => {
        if (!isWanted()) return;
        made = this.now();
        this.tellComputer(at, { is: "still", n, bytes: bytes.byteLength, side });
        for (const part of partsOf(bytes)) at.link.send(part);
      })
      .catch(() => isWanted() && this.gets?.done(null));
    const got = await answer;
    this.gets = null;
    const found = got && checked(got, side);
    if (!found) {
      this.who.late();
      return null;
    }
    const back = this.now();
    this.who.answered(back);
    const to = <P extends { x: number; y: number }>(p: P): P => ({
      ...p,
      ...{ x: crop.x + (p.x * crop.size) / side, y: crop.y + (p.y * crop.size) / side },
    });
    const { open, look } = got;
    const far = { make: made - began, send: Math.max(0, back - made - open - look), open, look };
    return { calibration: found.calibration.map(to), tips: found.tips.map(to), far };
  }

  private connect(): void {
    this.end();
    const { pair } = this;
    if (!pair || !this.send) return;
    const call = Math.random().toString(36).slice(2, 12).padEnd(10, "0");
    const at: Try = {
      link: (this.o.link ?? fromPhone)({
        up: () => this.at === at && void this.prove(at),
        heard: (data) => {
          if (this.at !== at || typeof data !== "string") return;
          at.silent = 0;
          const m = JSON.parse(data) as FromComputer;
          at.heard = at.heard.then(() => this.heard(at, m));
        },
        lost: () => this.at === at && this.drop(),
      }),
      ...{ call, key: pair.key, offer: "", answer: "", isUp: false, isProven: false },
      ...{ side: null, heard: Promise.resolve(), silent: 0, pinged: 0, isInTime: false, readyAt: Infinity },
    };
    this.at = at;
    at.link.offer().then(
      (sdp) => {
        if (this.at !== at) return;
        at.offer = sdp;
        this.say({ type: "count.signal", to: pair.with, data: { kind: "offer", call, sdp } });
      },
      () => this.at === at && this.drop(),
    );
    this.nextTry = setTimeout(() => {
      if (this.at === at && !at.isUp) this.drop();
    }, TRY_MS);
    this.pinger = setInterval(() => this.ping(at), PING_MS);
  }
  private async answered(at: Try, sdp: string): Promise<void> {
    at.answer = sdp;
    await at.link.answered(sdp).catch(() => this.at === at && this.drop());
  }
  private async prove(at: Try): Promise<void> {
    at.isUp = true;
    at.silent = 0;
    this.tellComputer(at, { is: "phone", sum: await sumOf("phone", at.key, at) });
  }
  private ping(at: Try): void {
    if (!at.isUp) return;
    if (++at.silent > (at.isProven ? MOST_SILENT : MOST_UNKNOWN)) return this.drop();
    if (!at.isProven) return;
    at.pinged = this.now();
    this.tellComputer(at, { is: "ping", n: ++this.n });
  }
  private async heard(at: Try, m: FromComputer): Promise<void> {
    if (this.at !== at) return;
    if (m.is === "computer") {
      const isIt = m.sum === (await sumOf("computer", at.key, at));
      if (this.at !== at) return;
      if (!isIt) return this.drop();
      at.isProven = true;
    } else if (!at.isProven) return;
    else if (m.is === "ready") {
      const may = mayLook(m.model, this.o.model());
      at.side = may ? m.side : null;
      at.readyAt = this.now();
      this.wasThere = true;
      this.tell({ link: may ? "ready" : "another-model" });
      at.isInTime = true;
    } else if (m.is === "pong") {
      if (this.now() - at.pinged <= LATE_MS) at.isInTime = true;
    } else if (m.is === "found") {
      if (this.gets?.n === m.n) this.gets.done(m);
    } else if (m.is === "stops") {
      const { chosen } = this.state;
      this.onPhone();
      // When it offers itself again, this phone asks again.
      if (chosen) this.refused.delete(chosen.name);
      this.tell({ stopped: chosen?.number ?? null });
    }
  }

  /** And then again, a bit later each time. */
  private drop(why?: "busy"): void {
    const { at } = this;
    const isUnreachable = at !== null && !at.isUp && at.answer !== "";
    if (at && this.now() - at.readyAt >= GOOD_MS) this.tries = 0;
    this.end();
    // What people can do about it stays there while it tries again.
    this.tell({ link: why ?? (isUnreachable ? "unreachable" : this.wasThere ? "gone" : this.state.link) });
    const wait = PAUSES_MS[Math.min(this.tries++, PAUSES_MS.length - 1)]!;
    this.nextTry = setTimeout(() => this.connect(), wait);
  }
  private end(): void {
    clearTimeout(this.nextTry);
    clearInterval(this.pinger);
    const { at } = this;
    this.at = null;
    at?.link.close();
    // The look that waits for it is done here.
    this.gets?.done(null);
    this.stills.clear();
  }

  private say(m: ClientMessageInput): void {
    this.send?.(m);
  }
  private tellComputer(at: Try, m: FromPhone): void {
    at.link.send(JSON.stringify(m));
  }
  /** After a yes it first says that it connects. */
  private saidForAMoment({ said, link }: Partial<ComputerState>): void {
    if (said === undefined && link === undefined) return;
    clearTimeout(this.says);
    const now = this.state.said;
    if (!now || (now.is === "yes" && this.state.link === "connecting")) return;
    this.says = setTimeout(() => this.tell({ said: null }), SAID_MS);
  }
  private tell(more: Partial<ComputerState>): void {
    const next = { ...this.state, ...more };
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    const isNewLink = next.link !== this.state.link;
    this.state = next;
    if (isNewLink) clearTimeout(this.patience);
    if (isNewLink && next.link === "connecting")
      this.patience = setTimeout(() => this.tell({ link: "unreachable" }), PATIENCE_MS);
    this.saidForAMoment(more);
    for (const listener of this.listeners) listener();
  }
}

/** The same part of the picture that the model on this phone would get, as a file. */
class Stills {
  private canvas: HTMLCanvasElement | null = null;
  readonly of = async (picture: Frame, crop: Crop, side: number): Promise<ArrayBuffer> => {
    const canvas = (this.canvas ??= document.createElement("canvas"));
    if (canvas.width !== side) canvas.width = canvas.height = side;
    const context = canvas.getContext("2d", { alpha: false })!;
    context.fillStyle = "#000";
    context.fillRect(0, 0, side, side);
    context.drawImage(picture, crop.x, crop.y, crop.size, crop.size, 0, 0, side, side);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", QUALITY));
    if (!blob) throw new Error("no picture");
    return blob.arrayBuffer();
  };
  /** Safari keeps the memory of a canvas that nobody uses any more, unless it has no size. */
  clear(): void {
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    this.canvas = null;
  }
}
