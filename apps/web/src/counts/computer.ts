import type { Detector } from "@knurl/detector-onnx";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { ChipWait } from "../computerTest/chipWait";
import { Incoming, onComputer } from "../computerTest/link";
import { keepKey, keptKey } from "./countKey";
import { sumOf, type FromComputer, type FromPhone, type Still } from "./talk";

/** A phone asks every second. After this long it's gone, and another one can take its place. */
const GONE_MS = 30_000;
const LOOK_MS = 1000;
/** A phone that sends its pictures here does that several times a second. */
const COUNTS_MS = 2000;
/** Somebody said yes, and after this long the two still haven't found each other. */
const APART_MS = 12_000;
/**
 * A whole look may take 180 ms, or the camera misses darts. Making a picture and sending it takes about 62 of those on a good
 * home network. With a slower one the phone notices that during the game, and goes on by itself.
 */
const LOOK_AT_MOST_MS = 180 - 62;
/** A connection that is closed at once takes the last message with it. */
const GOODBYE_MS = 500;
/** One is enough work for most computers. */
const MOST_PHONES = 2;

/** What a phone's pictures are looked at with. */
export interface Model {
  detector: Pick<Detector, "find" | "dispose">;
  file: string;
  /** Gets round a browser that hears late that the graphics chip is done. Null on the processor. */
  chip: Pick<ChipWait, "during" | "close"> | null;
  /** The largest square that it can use, in pixels. */
  side: number;
  /** How long one look takes here. */
  ms: number;
}
export type ComputerLink = ReturnType<typeof onComputer>;
export interface CountsHereOptions {
  room: string;
  start: () => Promise<Model>;
  link?: typeof onComputer;
  open?: (bytes: ArrayBuffer[]) => Promise<ImageBitmap>;
  now?: () => number;
}
export interface CountsHereState {
  /** `taken`: another tab is this computer now. */
  is: "loading" | "failed" | "slow" | "offers" | "taken" | "stopped";
  number: number | null;
  /** How many phones are connected. */
  phones: number;
  /** Pictures looked at. */
  looks: number;
  /** How many phones send their pictures here now. */
  counting: number;
  /** The camera phones at this board, and how many of them said yes or no to this computer. */
  cameras: number;
  yes: number;
  no: number;
  /** One said yes, and the two can't reach each other. */
  isApart: boolean;
  why: string;
}

interface Phone {
  from: string;
  link: ComputerLink;
  isUp: boolean;
  isProven: boolean;
  heardAt: number;
  /** When its last picture came. */
  sentAt: number;
}

/**
 * This computer looks at the pictures of camera phones that said yes to it. It keeps nothing of them, and remembers nothing from
 * one picture to the next. It works on what comes in, and not on a timer: those are slow in a page that nobody sees.
 */
export class CountsHere {
  private state: CountsHereState = {
    ...{ is: "loading", number: null, phones: 0, looks: 0, why: "" },
    ...{ counting: 0, cameras: 0, yes: 0, no: 0, isApart: false },
  };
  private readonly listeners = new Set<() => void>();
  private send: ((m: ClientMessageInput) => void) | null = null;
  private model: Model | null = null;
  private me: string | null = null;
  /** The list has shown this computer since it offered itself. */
  private isListed = false;
  private readonly keys = new Map<string, string>();
  private phones: Phone[] = [];
  /** Since when a phone that said yes isn't connected. */
  private waitsSince: number | null = null;
  private isOver = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;

  constructor(private readonly o: CountsHereOptions) {
    this.now = o.now ?? (() => performance.now());
    this.timer = setInterval(() => {
      for (const p of this.phones) if (this.now() - p.heardAt > GONE_MS) this.leave(p);
      this.count();
    }, LOOK_MS);
    o.start().then(
      (model) => {
        this.model = model;
        if (this.isOver) return this.letGo();
        if (this.state.is !== "loading") return;
        if (model.ms > LOOK_AT_MOST_MS) {
          this.letGo();
          return this.tell({ is: "slow" });
        }
        this.tell({ is: "offers" });
        this.offer();
      },
      (e: unknown) => this.fail(e),
    );
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): CountsHereState => this.state;

  /** `send`: null while there is no connection to the room. The phones that are connected go on without it. */
  connected(send: ((m: ClientMessageInput) => void) | null): void {
    this.send = send;
    this.offer();
  }

  received(m: ServerMessage): void {
    if (m.type === "welcome") {
      this.me = m.clientId;
      this.isListed = false;
    }
    if (m.type === "count.offered") {
      keepKey(this.o.room, m.key);
      this.tell({ number: m.number });
    } else if (m.type === "members") {
      const me = m.members.find((o) => o.clientId === this.me);
      const mine = me?.counts;
      const cameras = m.members.filter((o) => o.role === "camera" && o.board === me?.board);
      const said = (yes: boolean) =>
        cameras.filter(({ countedBy: c }) => mine?.name && c?.name === mine.name && c.yes === yes).length;
      this.tell({ cameras: cameras.length, yes: said(true), no: said(false) });
      this.count();
      if (mine?.name) this.isListed = true;
      // It slept, and another tab with the same key took its place. During a test evening nobody is listed.
      else if (this.isListed && !m.testEvening && this.state.is === "offers") this.stop("taken");
    } else if (m.type === "count.pair") this.keys.set(m.with, m.key);
    else if (m.type === "count.signal" && m.data.kind === "offer") this.called(m.from, m.data.call, m.data.sdp);
  }

  /** Somebody at this computer says so, or another tab took its place. */
  stop(is: "stopped" | "taken" | "failed" = "stopped"): void {
    this.tell({ is });
    for (const p of [...this.phones]) {
      // What the phone said yes to is the other tab now.
      if (!p.isProven || is === "taken") this.leave(p);
      else {
        this.say(p, { is: "stops" });
        setTimeout(() => this.leave(p), GOODBYE_MS);
      }
    }
    if (is !== "taken") this.send?.({ type: "count.offer", state: "off" });
  }
  close(): void {
    this.isOver = true;
    clearInterval(this.timer);
    for (const p of [...this.phones]) this.leave(p);
    this.listeners.clear();
    this.letGo();
  }
  private letGo(): void {
    this.model?.chip?.close();
    void this.model?.detector.dispose();
    this.model = null;
  }

  /** Somebody presses for it, after they couldn't reach each other. The server then brings the two together again. */
  tryAgain(): void {
    this.waitsSince = null;
    this.count();
    this.offer();
  }
  private offer(): void {
    if (this.state.is !== "offers") return;
    const key = keptKey(this.o.room);
    this.send?.({ type: "count.offer", state: "offers", ...(key !== null && { key }) });
  }

  private called(from: string, call: string, offer: string): void {
    const key = this.keys.get(from);
    const { model } = this;
    const answer = (data: Extract<ClientMessageInput, { type: "count.signal" }>["data"]) =>
      this.send?.({ type: "count.signal", to: from, data });
    if (!key || !model || this.state.is !== "offers") return;
    for (const before of this.phones.filter((p) => p.from === from)) this.leave(before);
    if (this.phones.length >= MOST_PHONES) return answer({ kind: "cant", call, reason: "busy" });
    const sdp = { offer, answer: "" };
    const incoming = new Incoming<Still>((still, parts) => {
      if (phone.isProven) void this.look(phone, still, parts);
    });
    let said = Promise.resolve();
    const phone: Phone = {
      ...{ from, isUp: false, isProven: false, heardAt: this.now(), sentAt: -Infinity },
      link: (this.o.link ?? onComputer)({
        up: () => {
          phone.isUp = true;
          said = sumOf("computer", key, sdp).then((sum) => this.say(phone, { is: "computer", sum }));
        },
        heard: (data) => {
          phone.heardAt = this.now();
          const m = typeof data === "string" ? (JSON.parse(data) as FromPhone) : null;
          if (m?.is === "phone") void prove(m.sum);
          else if (m?.is === "ping") this.say(phone, { is: "pong", n: m.n });
          else incoming.take(data);
        },
        lost: () => this.leave(phone),
      }),
    };
    const prove = async (sum: string) => {
      if (sum !== (await sumOf("phone", key, sdp))) return this.leave(phone);
      // The phone takes nothing from a computer that it doesn't know yet.
      await said;
      phone.isProven = true;
      this.say(phone, { is: "ready", model: model.file, side: model.side });
      this.count();
    };
    this.phones = [...this.phones, phone];
    phone.link.answer(offer).then(
      (text) => {
        sdp.answer = text;
        answer({ kind: "answer", call, sdp: text });
      },
      () => this.leave(phone),
    );
  }

  private async look(phone: Phone, { n, side }: Still, parts: ArrayBuffer[]): Promise<void> {
    if (this.state.is !== "offers") return;
    const began = this.now();
    phone.sentAt = began;
    if (this.state.counting === 0) this.count();
    try {
      const picture = await (this.o.open ?? opened)(parts);
      try {
        const at = this.now();
        const { chip, detector } = this.model!;
        const work = () => detector.find(picture, { x: 0, y: 0, size: side });
        const found = await (chip ? chip.during(work) : work());
        this.say(phone, { is: "found", n, open: at - began, look: this.now() - at, ...found });
        this.tell({ looks: this.state.looks + 1 });
      } finally {
        picture.close();
      }
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown): void {
    if (this.isOver || this.state.is === "failed") return;
    this.tell({ why: (e instanceof Error ? e.message : String(e)).slice(0, 160) });
    this.stop("failed");
  }
  private leave(phone: Phone): void {
    if (!this.phones.includes(phone)) return;
    this.phones = this.phones.filter((p) => p !== phone);
    phone.link.close();
    this.count();
  }
  private count(): void {
    const now = this.now();
    const phones = this.phones.filter((p) => p.isProven).length;
    if (phones > 0 || this.state.yes === 0) this.waitsSince = null;
    else this.waitsSince ??= now;
    const counting = this.phones.filter((p) => now - p.sentAt < COUNTS_MS).length;
    this.tell({ phones, counting, isApart: this.waitsSince !== null && now - this.waitsSince > APART_MS });
  }
  private say(phone: Phone, m: FromComputer): void {
    if (this.phones.includes(phone)) phone.link.send(JSON.stringify(m));
  }
  private tell(more: Partial<CountsHereState>): void {
    const next = { ...this.state, ...more };
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

const opened = (bytes: ArrayBuffer[]) => createImageBitmap(new Blob(bytes, { type: "image/jpeg" }));
