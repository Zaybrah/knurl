import type { Crop, Point } from "@knurl/detector-onnx";
import type { VideoSignal } from "@knurl/protocol";
import type { FrameSize } from "../cameraPicture";
import { boardSquare, wholeSquare } from "../training/square";
import { fromPhone, inRoom, partsOf, type FromComputer } from "./link";
import { Numbers, type Connection, type Ends } from "./numbers";

/** The part around the board, with room for the model to find it again when the phone moves. */
const MOST_SIDE = 830;
const QUALITY = 0.9;
/** Smaller changes are the model's own. */
const MOVED = 0.05;
/** Without a board for so many looks, it sends the whole middle again. */
const NO_BOARD = 10;
/** After this long the computer gives no answer. */
const SILENT_MS = 2000;
/** And then it's another try. The server passes on 20 messages a minute. */
const TRY_MS = 8000;
/**
 * A computer that sleeps, or a browser that stops, goes without a word, and the phone's own browser can take a minute to see
 * that. So after this long without an answer, or without the key, it connects again.
 */
const GONE_MS = { answer: 10_000, key: 5000 };
const NO_FRAME_MS = 300;

/** The square for the next still, from where the board was in this one. The same one when it hardly changes. */
export function nextSquare(now: Crop, side: number, board: readonly Point[], frame: FrameSize): Crop {
  const scale = now.size / side;
  const next = boardSquare(
    board.map(({ x, y }) => ({ x: now.x + x * scale, y: now.y + y * scale })),
    frame,
  );
  if (!next) return now;
  const isOther = (["x", "y", "size"] as const).some((k) => Math.abs(next[k] - now[k]) > MOVED * now.size);
  return isOther ? next : now;
}
/** Never more than the camera's own pixels. */
export const stillSide = (square: Crop): number => Math.min(MOST_SIDE, Math.floor(square.size));

export interface PhoneState {
  says:
    | "looking-for"
    | "connecting"
    | "unreachable"
    | "starts"
    | "on"
    | "silent"
    | "no-room"
    | "wrong-code"
    | "off"
    | "failed";
  why: string;
  connection: Connection;
  computer: Ends["computer"];
  board: boolean;
  darts: number;
  /** When this was so. */
  now: number;
}

interface Try {
  link: ReturnType<typeof fromPhone>;
  call: string;
  /** The computer said how to reach it. */
  answered: boolean;
  up: boolean;
  /** When it last said something, or the two were connected. */
  heardAt: number;
  /** Its model has started. */
  ready: boolean;
}

const newPicture = (video: HTMLVideoElement) =>
  new Promise<void>((done) => {
    const timer = setTimeout(() => {
      video.cancelVideoFrameCallback?.(handle);
      done();
    }, NO_FRAME_MS);
    const handle = video.requestVideoFrameCallback?.(() => {
      clearTimeout(timer);
      done();
    });
  });

/** Sends stills of this video to the computer with this key, one at a time, until it's stopped. */
export function sendStills(
  video: HTMLVideoElement,
  { room, key }: { room: string; key: string },
  changed: (state: PhoneState) => void,
): { numbers: Numbers; stop: () => void } {
  const numbers = new Numbers();
  let state: PhoneState = {
    ...{ says: "looking-for", why: "", connection: "none", computer: null, board: false, darts: 0, now: 0 },
  };
  const tell = (more: Partial<PhoneState>) => changed((state = { ...state, ...more, now: Date.now() }));
  let isOver = false;
  let screen: string | null = null;
  let isKnown = false;
  let at: Try | null = null;
  let nextTry: ReturnType<typeof setTimeout> | undefined;
  /** What waits for the answer to this still, or for the computer to be ready. */
  let isOurs = false;
  /** A screen in the room without the key of our code. */
  let wrong: string | null = null;
  let gets: { n: number; done: (answer: Extract<FromComputer, { is: "answer" }> | null) => void } | null = null;
  let goesOn: (() => void) | null = null;
  let silentSince: number | null = null;

  const place = inRoom(room, "camera", {
    heard: (m) => {
      if (m.type === "welcome") {
        isKnown = false;
        if (!m.video) return tell({ says: "off" });
        place.send({ type: "camera.status", status: "watching", video: true });
      } else if (m.type === "members") {
        isKnown = m.members.some((o) => o.camera?.video);
        // The newest: one that sleeps can still be there.
        const before = screen;
        screen = m.members.filter((o) => o.role === "scoreboard").at(-1)?.clientId ?? null;
        // Also when it still waits for one that is gone.
        if ((!at && nextTry === undefined) || (!at?.up && screen !== before)) connect();
      } else if (m.type === "video.signal" && m.data.kind === "answer" && m.data.call === at?.call) {
        at.answered = true;
        at.link.answered(m.data.sdp).catch(() => undefined);
      }
    },
    noRoom: () => tell({ says: "no-room" }),
  });

  function connect(): void {
    clearTimeout(nextTry);
    nextTry = undefined;
    if (isOver || !isKnown || screen === null || screen === wrong) return;
    at?.link.close();
    const to = screen;
    const call = Math.random().toString(36).slice(2, 12).padEnd(10, "0");
    const link = fromPhone({
      up: () => {
        mine.up = true;
        mine.heardAt = performance.now();
      },
      heard: (data) => {
        if (mine !== at || typeof data !== "string") return;
        mine.heardAt = performance.now();
        hear(JSON.parse(data) as FromComputer);
      },
      lost: () => mine === at && drop(),
    });
    isOurs = false;
    const mine: Try = (at = { link, call, answered: false, up: false, heardAt: 0, ready: false });
    if (state.says === "looking-for") tell({ says: "connecting" });
    link.offer().then(
      (sdp) =>
        mine === at && place.send({ type: "video.signal", to, data: { kind: "offer", call, sdp } as VideoSignal }),
      () => undefined,
    );
    nextTry = setTimeout(() => {
      nextTry = undefined;
      if (mine !== at || mine.up) return;
      // It said how to reach it, and that doesn't work.
      if (mine.answered && state.connection !== "straight") tell({ says: "unreachable", connection: "unreachable" });
      drop();
    }, TRY_MS);
  }
  /** Also when it goes between two stills. */
  function quiet(since: number): void {
    silentSince ??= since;
    numbers.silent(silentSince);
    tell({ says: "silent" });
  }
  function drop(): void {
    at?.link.close();
    at = null;
    if (state.says === "on") quiet(Date.now());
    gets?.done(null);
    clearTimeout(nextTry);
    if (!isOver) nextTry = setTimeout(connect, 1000);
  }
  function hear(m: FromComputer): void {
    if (m.is === "computer") {
      isOurs = m.key === key;
      if (!isOurs) {
        // It gets no picture, and isn't asked again.
        wrong = screen;
        tell({ says: "wrong-code" });
        return drop();
      }
      tell({ connection: "straight", ...(state.says !== "silent" && { says: "starts" }) });
    } else if (!isOurs) return;
    else if (m.is === "ready") {
      at!.ready = true;
      tell({ computer: { ...m.device, model: m.model, on: m.on, wait: m.wait } });
      goesOn?.();
    } else if (m.is === "failed") {
      // It looks at nothing more until its page is loaded again, so the reason stays.
      at!.ready = false;
      tell({ says: "failed", why: m.why });
      gets?.done(null);
    } else if (m.is === "answer" && gets?.n === m.n) gets.done(m);
  }

  const watch = setInterval(() => {
    // With a phone that sends nothing now, such as one that somebody put away, there is nothing to answer.
    if (!at?.up || (at.ready && !gets)) return;
    if (performance.now() - at.heardAt > (isOurs ? GONE_MS.answer : GONE_MS.key)) drop();
  }, 500);

  const canvas = document.createElement("canvas");
  const loop = async () => {
    let square: Crop | null = null;
    let frame = { width: 0, height: 0 };
    let isNew = true;
    let without = 0;
    for (let n = 1; !isOver; n++) {
      if (!at?.ready) {
        await new Promise<void>((done) => (goesOn = done));
        isNew = true;
      }
      await newPicture(video);
      const { videoWidth: width, videoHeight: height } = video;
      if (isOver) return;
      if (!at?.ready || width === 0 || document.visibilityState !== "visible") continue;
      if (!square || frame.width !== width || frame.height !== height) {
        frame = { width, height };
        square = wholeSquare(frame);
        isNew = true;
      }
      const began = performance.now();
      const side = stillSide(square);
      if (canvas.width !== side) canvas.width = canvas.height = side;
      const context = canvas.getContext("2d", { alpha: false })!;
      context.imageSmoothingQuality = "high";
      context.drawImage(video, square.x, square.y, square.size, square.size, 0, 0, side, side);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", QUALITY));
      const bytes = await blob?.arrayBuffer();
      if (!bytes) continue;
      const made = performance.now();
      const link = at?.ready ? at.link : null;
      if (!link || isOver) continue;
      const sentAt = Date.now();
      link.send(JSON.stringify({ is: "still", n, bytes: bytes.byteLength, anew: isNew }));
      for (const part of partsOf(bytes)) link.send(part);
      const late = setTimeout(() => quiet(sentAt), SILENT_MS);
      const answer = await new Promise<Parameters<NonNullable<typeof gets>["done"]>[0]>((done) => (gets = { n, done }));
      gets = null;
      clearTimeout(late);
      const back = performance.now();
      if (isOver) return;
      if (!answer) continue;
      isNew = false;
      const { open, look, away, board, darts } = answer;
      if (silentSince !== null) {
        numbers.answers(Date.now());
        silentSince = null;
      } else {
        const send = Math.max(0, back - made - open - look);
        numbers.add({
          ...{ at: began, make: made - began, send, open, look, all: back - began },
          ...{ bytes: bytes.byteLength, side, away, board: board !== null },
        });
      }
      tell({ says: "on", board: board !== null, darts });
      without = board ? 0 : without + 1;
      const next: Crop = board
        ? nextSquare(square, side, board, frame)
        : without % NO_BOARD === 0
          ? wholeSquare(frame)
          : square;
      if (next.x !== square.x || next.y !== square.y || next.size !== square.size) {
        square = next;
        isNew = true;
      }
    }
  };
  loop().catch((e: unknown) => !isOver && tell({ says: "failed", why: e instanceof Error ? e.message : String(e) }));

  return {
    numbers,
    stop: () => {
      isOver = true;
      clearInterval(watch);
      clearTimeout(nextTry);
      at?.link.close();
      at = null;
      place.close();
      goesOn?.();
      gets?.done(null);
      canvas.width = canvas.height = 0;
    },
  };
}
