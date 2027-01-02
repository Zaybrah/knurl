import type { Detector } from "@knurl/detector-onnx";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { ChipWait } from "../computerTest/chipWait";
import { Incoming, onComputer } from "../computerTest/link";
import { sumOf, type FromComputer, type FromPhone, type Still } from "./talk";

/** A phone asks every second. After this long it's gone, and another one can take its place. */
const GONE_MS = 30_000;
const LOOK_MS = 5000;
/** A connection that is closed at once takes the last message with it. */
const GOODBYE_MS = 500;
/** One is enough work for most computers. */
const MOST_PHONES = 2;
/** In this tab: with it the computer is the same one again after a reload. */
const KEY = "knurl.countKey";

/** What a phone's pictures are looked at with. */
export interface Model {
  detector: Pick<Detector, "find" | "dispose">;
  file: string;
  /** Gets round a browser that hears late that the graphics chip is done. Null on the processor. */
  chip: Pick<ChipWait, "during" | "close"> | null;
  /** The largest square that it can use, in pixels. */
  side: number;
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
  is: "loading" | "failed" | "offers" | "taken" | "stopped";
  number: number | null;
  /** How many phones are connected. */
  phones: number;
  /** Pictures looked at. */
  looks: number;
  why: string;
}

interface Phone {
  from: string;
  link: ComputerLink;
  isUp: boolean;
  isProven: boolean;
  heardAt: number;
}

/**
 * This computer looks at the pictures of camera phones that said yes to it. It keeps nothing of them, and remembers nothing from
 * one picture to the next. It works on what comes in, and not on a timer: those are slow in a page that nobody sees.
 */
export class CountsHere {
  private state: CountsHereState = { is: "loading", number: null, phones: 0, looks: 0, why: "" };
  private readonly listeners = new Set<() => void>();
  private send: ((m: ClientMessageInput) => void) | null = null;
  private model: Model | null = null;
  private me: string | null = null;
  /** The list has shown this computer since it offered itself. */
  private isListed = false;
  private readonly keys = new Map<string, string>();
  private phones: Phone[] = [];
  private isOver = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;

  constructor(private readonly o: CountsHereOptions) {
    this.now = o.now ?? (() => performance.now());
    this.timer = setInterval(() => {
      for (const p of this.phones) if (this.now() - p.heardAt > GONE_MS) this.leave(p);
    }, LOOK_MS);
    o.start().then(
      (model) => {
        this.model = model;
        if (this.isOver) return this.letGo();
        if (this.state.is === "loading") this.tell({ is: "offers" });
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
      keep(this.o.room, m.key);
      this.tell({ number: m.number });
    } else if (m.type === "members") {
      const mine = m.members.find((o) => o.clientId === this.me)?.counts;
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
  }

  private offer(): void {
    if (this.state.is !== "offers") return;
    const key = kept(this.o.room);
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
      ...{ from, isUp: false, isProven: false, heardAt: this.now() },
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
    this.tell({ phones: this.phones.filter((p) => p.isProven).length });
  }
  private say(phone: Phone, m: FromComputer): void {
    if (this.phones.includes(phone)) phone.link.send(JSON.stringify(m));
  }
  private tell(more: Partial<CountsHereState>): void {
    this.state = { ...this.state, ...more };
    for (const listener of this.listeners) listener();
  }
}

const opened = (bytes: ArrayBuffer[]) => createImageBitmap(new Blob(bytes, { type: "image/jpeg" }));

function kept(room: string): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { room: string; key: string } | null;
    return s?.room === room ? s.key : null;
  } catch {
    return null;
  }
}
function keep(room: string, key: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ room, key }));
  } catch {
    // Private mode: after a reload it's another computer.
  }
}
