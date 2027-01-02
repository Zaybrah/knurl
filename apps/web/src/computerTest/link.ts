import {
  homeOnly,
  MAX_SDP,
  parseServerMessage,
  PROTOCOL_VERSION,
  type ClientMessageInput,
  type ServerMessage,
} from "@knurl/protocol";
import type { Point } from "@knurl/detector-onnx";
import type { Device } from "../speedTest";
import type { Wait } from "./chipWait";
import { gathered } from "../tvCamera/videoLink";

/** How the two pages of /computer-test find each other, and what goes straight from the one to the other. */

/** Before the bytes of a still. `anew`: it shows another part of the camera's picture than the one before. */
export interface Still {
  is: "still";
  n: number;
  bytes: number;
  anew: boolean;
}
export type FromComputer =
  /** First of all. `key`: of the code that the phone scanned, so that no other device in the room gets a picture. */
  | { is: "computer"; key: string }
  /** Every second while it can't look. */
  | { is: "here" }
  | { is: "ready"; device: Device; model: string; on: string; wait: Wait | null }
  | { is: "failed"; why: string }
  /** `board`: the four points of it, in pixels of the still. */
  | {
      is: "answer";
      n: number;
      open: number;
      look: number;
      away: boolean;
      board: Point[] | null;
      darts: number;
    };

/** Every browser takes a message of this size. */
const PART = 60_000;
const MOST_BYTES = 4_000_000;
export function partsOf(bytes: ArrayBuffer): ArrayBuffer[] {
  return Array.from({ length: Math.ceil(bytes.byteLength / PART) }, (_, i) => bytes.slice(i * PART, (i + 1) * PART));
}
/** Puts the parts of a still together again. They come in their order. */
export class Incoming<S extends Pick<Still, "is" | "bytes"> = Still> {
  private still: S | null = null;
  private parts: ArrayBuffer[] = [];
  private got = 0;
  constructor(private readonly whole: (still: S, parts: ArrayBuffer[]) => void) {}
  take(data: unknown): void {
    if (typeof data === "string") {
      const still = JSON.parse(data) as S;
      this.still = still.is === "still" && still.bytes > 0 && still.bytes <= MOST_BYTES ? still : null;
      this.parts = [];
      this.got = 0;
    } else if (this.still && data instanceof ArrayBuffer) {
      const { still } = this;
      this.parts.push(data);
      this.got += data.byteLength;
      if (this.got < still.bytes) return;
      this.still = null;
      const parts = this.parts;
      this.parts = [];
      if (this.got === still.bytes) this.whole(still, parts);
    }
  }
}

const AGAIN_MS = 1000;
const PING_MS = 5000;
/** A device in the room of the test. It comes back by itself, also after the computer slept. */
export function inRoom(
  room: string,
  role: "camera" | "scoreboard",
  { heard, noRoom }: { heard: (m: ServerMessage) => void; noRoom: () => void },
): { send: (m: ClientMessageInput) => void; close: () => void } {
  let socket: WebSocket | null = null;
  let isOver = false;
  let waits = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  const say = (m: ClientMessageInput) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m));
  };
  const open = () => {
    const mine = (socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws`));
    waits = false;
    mine.onopen = () => say({ type: "hello", protocol: PROTOCOL_VERSION, room, role });
    mine.onmessage = (e) => {
      if (mine !== socket) return;
      waits = false;
      const m = parseServerMessage(String(e.data));
      if (!m.ok) return;
      if (m.value.type === "error" && m.value.code === "no-room") {
        close();
        noRoom();
      } else heard(m.value);
    };
    mine.onclose = () => mine === socket && lost();
  };
  const lost = () => {
    const old = socket;
    socket = null;
    old?.close();
    clearTimeout(again);
    if (!isOver) again = setTimeout(open, AGAIN_MS);
  };
  const pings = setInterval(() => {
    // Also one that doesn't open.
    if (waits) return lost();
    if (!socket) return;
    waits = true;
    say({ type: "ping" });
  }, PING_MS);
  const close = () => {
    isOver = true;
    clearInterval(pings);
    lost();
  };
  open();
  return { send: say, close };
}

interface Events {
  /** Both can send. */
  up: () => void;
  heard: (data: unknown) => void;
  /** Once. It doesn't come back. */
  lost: () => void;
}
export interface Straight {
  send: (data: string | ArrayBuffer) => void;
  close: () => void;
}
const described = async (pc: RTCPeerConnection): Promise<string> => {
  await gathered(pc);
  const sdp = homeOnly(pc.localDescription!.sdp);
  if (sdp.length > MAX_SDP) throw new RangeError("The description is too long");
  return sdp;
};
/** No server helps to connect, and only addresses inside a home are used: so it's straight, or it isn't there. */
function straight({ up, heard, lost }: Events) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  let channel: RTCDataChannel | null = null;
  let isOver = false;
  const end = () => {
    if (isOver) return;
    isOver = true;
    pc.close();
    lost();
  };
  pc.addEventListener("iceconnectionstatechange", () => pc.iceConnectionState === "failed" && end());
  const take = (it: RTCDataChannel) => {
    channel = it;
    it.binaryType = "arraybuffer";
    it.addEventListener("open", up);
    it.addEventListener("message", (e) => !isOver && heard(e.data));
    it.addEventListener("close", end);
    if (it.readyState === "open") up();
  };
  const link: Straight = {
    send: (data) => {
      if (channel?.readyState !== "open") return;
      if (typeof data === "string") channel.send(data);
      else channel.send(data);
    },
    close: () => {
      isOver = true;
      pc.close();
    },
  };
  return { pc, take, link };
}
export function fromPhone(events: Events): Straight & {
  offer: () => Promise<string>;
  answered: (sdp: string) => Promise<void>;
} {
  const { pc, take, link } = straight(events);
  take(pc.createDataChannel("stills"));
  return {
    ...link,
    offer: async () => {
      await pc.setLocalDescription(await pc.createOffer());
      return described(pc);
    },
    answered: (sdp) => pc.setRemoteDescription({ type: "answer", sdp: homeOnly(sdp) }),
  };
}
export function onComputer(events: Events): Straight & { answer: (offer: string) => Promise<string> } {
  const { pc, take, link } = straight(events);
  pc.addEventListener("datachannel", ({ channel }) => take(channel));
  return {
    ...link,
    answer: async (offer) => {
      await pc.setRemoteDescription({ type: "offer", sdp: homeOnly(offer) });
      await pc.setLocalDescription(await pc.createAnswer());
      return described(pc);
    },
  };
}
