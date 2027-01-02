import type { BoardPhone } from "@knurl/protocol/board-session";
import { LARGE_SIZE, sizeAtMost, sizeNow } from "./cameraSize";
import { usualCamera } from "./useCameraStream";

/**
 * Which camera on the back it is. Chromium on Android takes the last one that it finds when several fit as well, and that
 * can be the wide-angle one: the board is much smaller in that from the same place. It numbers them as Android does, in which
 * the main one is always 0. Other browsers, such as Safari, name their cameras otherwise and choose the right one themselves.
 * And so does a webcam on a PC: there it stays the one that the browser gives, which can be the one that somebody chose.
 *
 * The names and ids are only looked at here. They are never sent or kept: see BoardPhoneSchema.
 */
const NUMBER = /^camera2 (\d+)\b/;
const numberOf = (label: string): number | null => {
  const [, number] = NUMBER.exec(label) ?? [];
  return number === undefined ? null : Number(number);
};

type Device = MediaDeviceInfo & { getCapabilities?: () => MediaTrackCapabilities };
/** Only once the page may use the camera: before that a browser says nothing of them. */
function canOf(device: Device): MediaTrackCapabilities {
  try {
    return device.getCapabilities?.() ?? {};
  } catch {
    return {};
  }
}
function isOnBack(device: Device): boolean {
  const { facingMode } = canOf(device);
  // A name can be in the language of the phone.
  return facingMode?.length ? facingMode.includes("environment") : /facing back|\bback\b.*camera/i.test(device.label);
}
const backCameras = async (): Promise<Device[]> =>
  (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && isOnBack(d));
type Size = typeof LARGE_SIZE;
/** Whether it can give what the page asks for. Null when the browser doesn't say. */
const gives = (d: Device, size: Size): boolean | null => {
  const { width, height } = canOf(d);
  if (!width?.max || !height?.max) return null;
  const [long, short] = [Math.max(width.max, height.max), Math.min(width.max, height.max)];
  return long >= size.width.ideal && short >= size.height.ideal;
};

/**
 * The id of a better one than this, or null. Two cameras of one phone often differ a little in size, and that says nothing:
 * only one that can't give what is asked for, while this one can, is no better.
 */
async function betterThan(track: MediaStreamTrack, size: Size): Promise<string | null> {
  const now = numberOf(track.label);
  if (now === null || now === 0) return null;
  const all = (await backCameras()).flatMap((device) => {
    const number = numberOf(device.label);
    return number === null ? [] : [{ device, number, isLarge: gives(device, size) }];
  });
  const isLarge = all.find((c) => c.number === now)?.isLarge === true;
  const better = all
    .filter((c) => c.number < now && !(isLarge && c.isLarge === false))
    .sort((a, b) => a.number - b.number)[0];
  return better?.device.deviceId || null;
}

const stop = (stream: MediaStream) => stream.getTracks().forEach((t) => t.stop());
/** A camera that answers so late won't come any more. */
const OPENS_MS = 10_000;
/**
 * After a refusal the main camera is asked for again, with these pauses: a phone can need a moment to let go of the one
 * before, and at the first choice its own camera app can still have it, such as after the photos for a board session.
 */
const REFUSED_MS = { first: [500, 1000, 1500], later: [500] };
/** So long it tries to get the browser's own choice back, counted while the page is in view, and with these pauses. */
const BACK_MS = 20_000;
const PAUSES_MS = [0, 500, 1500];
const PAUSE_MS = 2000;

/** The page doesn't want a camera any more. */
class Ended extends Error {}
class Hangs extends Error {}
/** It was there, and this page closed it. `again`: for useCameraStream, to begin anew once the page is back in view. */
class Lost extends Error {
  readonly again = true;
}

/** Waits for `what` at most so long, and until `signal`. */
async function within<T>(what: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end = (): void => undefined;
  const ends = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Hangs("The camera doesn't answer")), ms);
    end = () => no(new Ended());
    if (signal.aborted) end();
    signal.addEventListener("abort", end);
  });
  try {
    return await Promise.race([what, ends]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", end);
  }
}
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  within(new Promise<void>((done) => setTimeout(done, ms)), ms + 1000, signal);
/** One that comes later than that is closed at once: nobody would use it. */
async function opened(opens: Promise<MediaStream>, ms: number, signal: AbortSignal): Promise<MediaStream> {
  try {
    return await within(opens, ms, signal);
  } catch (e) {
    void opens.then(stop, () => undefined);
    throw e;
  }
}
const isInView = () => document.visibilityState === "visible";
async function inView(signal: AbortSignal): Promise<void> {
  while (!isInView()) {
    let seen = (): void => undefined;
    const changes = new Promise<void>((done) => (seen = done));
    document.addEventListener("visibilitychange", seen);
    try {
      await within(changes, 2 ** 31 - 1, signal);
    } finally {
      document.removeEventListener("visibilitychange", seen);
    }
  }
}

/** Of these the largest picture was asked for when they were opened. Asking again would only take time. */
const large = new WeakSet<object>();
export const isAskedLarge = (video: HTMLVideoElement): boolean =>
  video.srcObject !== null && large.has(video.srcObject);

/**
 * Until when this phone doesn't try its main camera, because it gave no answer: that takes 10 seconds each time. Not for
 * longer than a day, so that one bad moment doesn't keep a phone on another camera. And not after a refusal: that costs a few
 * seconds, and the phone's own camera app can still have had it, such as after the photos for a board session.
 */
const KEY = "knurl.mainCamera";
const REMEMBER_MS = 24 * 3_600_000;
function didntOpen(): boolean {
  try {
    const left = Number(localStorage.getItem(KEY) ?? 0) - Date.now();
    // Later than that: the clock was changed.
    return left > 0 && left <= REMEMBER_MS;
  } catch {
    return false;
  }
}
function remember(fails: boolean): void {
  try {
    if (fails) localStorage.setItem(KEY, String(Date.now() + REMEMBER_MS));
    else localStorage.removeItem(KEY);
  } catch {
    // Then it tries again the next time.
  }
}

async function openThis(id: string, size: Size, signal: AbortSignal): Promise<MediaStream> {
  const opens = navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id }, ...size }, audio: false });
  const stream = await opened(opens, OPENS_MS, signal);
  if (stream.getVideoTracks()[0]?.getSettings().facingMode === "user") {
    stop(stream);
    throw new Error("That one is on the front");
  }
  if (size === LARGE_SIZE) large.add(stream);
  return stream;
}
/** One that gives no answer isn't asked again. */
async function openMain(id: string, size: Size, signal: AbortSignal, pauses: readonly number[]): Promise<MediaStream> {
  for (let nth = 0; ; nth++)
    try {
      return await openThis(id, size, signal);
    } catch (e) {
      const ms = pauses[nth];
      if (!(e instanceof DOMException) || ms === undefined) throw e;
      await pause(ms, signal);
    }
}

/**
 * What this page found out about the main camera. A new load knows nothing of it, and only that one closes a camera that works
 * to try the main one. `id`: it's better than what the browser chooses. `fails`: it didn't open. Asking for it again could
 * keep the other one busy too, so this page keeps what it has.
 */
const mainOne: { id: string | null; fails: boolean } = { id: null, fails: false };
/** Null when it doesn't open. */
async function tryMain(
  id: string,
  size: Size,
  signal: AbortSignal,
  choice: keyof typeof REFUSED_MS,
): Promise<MediaStream | null> {
  try {
    const stream = await openMain(id, size, signal, REFUSED_MS[choice]);
    remember(false);
    return stream;
  } catch (e) {
    if (e instanceof Ended) throw e;
    // A browser can refuse every camera to a page that nobody sees, and that says nothing about this one.
    mainOne.fails = !(e instanceof DOMException) || isInView();
    // While somebody looks at something else a browser can leave every camera waiting.
    if (e instanceof Hangs && isInView()) remember(true);
    return null;
  }
}

/** The browser's own choice, after this page closed it. Without one nobody can play, so it doesn't give up soon. */
async function openAgain(signal: AbortSignal): Promise<MediaStream> {
  let left = BACK_MS;
  let why: unknown;
  for (let nth = 0; left > 0; nth++) {
    await inView(signal);
    const from = performance.now();
    await pause(PAUSES_MS[nth] ?? PAUSE_MS, signal);
    try {
      // Another request can wait behind this one, so one that takes long isn't asked again.
      return await opened(usualCamera.open(), left, signal);
    } catch (e) {
      if (e instanceof Ended) throw e;
      why = e;
    }
    if (isInView()) left -= performance.now() - from;
  }
  throw new Lost(why instanceof Error ? why.message : String(why));
}

/**
 * The camera on the back that the browser chooses, or the main one when that was another one. Whatever goes wrong with
 * choosing, it ends with the one that the browser chooses. `small`: the usual picture, and not the largest. `signal`: the page
 * doesn't want it any more. What opens after that is closed, and nothing else is asked for.
 */
export async function openBackCamera(
  small: boolean,
  signal: AbortSignal = new AbortController().signal,
): Promise<MediaStream> {
  const size = small ? usualCamera.size : LARGE_SIZE;
  if (mainOne.fails) return openAgain(signal);
  // Not the first time on this page. Nothing is on now, so nothing that works has to be closed for it.
  if (mainOne.id !== null) return (await tryMain(mainOne.id, size, signal, "later")) ?? openAgain(signal);
  const first = await usualCamera.open();
  const track = first.getVideoTracks()[0];
  const better = track && !didntOpen() ? await betterThan(track, size).catch(() => null) : null;
  if (signal.aborted) {
    stop(first);
    throw new Ended();
  }
  if (better === null) return first;
  mainOne.id = better;
  // Most phones only open one at a time.
  stop(first);
  return (await tryMain(better, size, signal, "first")) ?? openAgain(signal);
}

/** For games: the model looks at a small copy, so the largest picture would only take memory. The same function each time. */
export const openGameCamera = (signal?: AbortSignal): Promise<MediaStream> => openBackCamera(true, signal);

/** What kind it is, when the browser's own name for it says so. */
function kindOf(label: string): NonNullable<BoardPhone["camera"]>["kind"] {
  const number = numberOf(label);
  if (number !== null) return number === 0 ? "main" : undefined;
  if (!/\bback\b.*camera/i.test(label)) return undefined;
  if (/dual|triple/i.test(label)) return "switches";
  if (/ultra wide/i.test(label)) return "wide-angle";
  if (/telephoto/i.test(label)) return "telephoto";
  return /^back camera$/i.test(label) ? "main" : undefined;
}

/** What there is to say of the camera that is on now. Only what this page picks itself, never its name or id. */
export async function aboutCamera(video: HTMLVideoElement): Promise<BoardPhone["camera"]> {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (!track) return undefined;
  const sizeOf = (size: { width: number; height: number } | null) =>
    size && { width: Math.round(size.width), height: Math.round(size.height) };
  const backs = (await backCameras().catch(() => [])).sort(
    (a, b) => (numberOf(a.label) ?? 0) - (numberOf(b.label) ?? 0),
  );
  const { deviceId } = track.getSettings();
  const nth = backs.findIndex((d) => (deviceId ? d.deviceId === deviceId : d.label === track.label)) + 1;
  const [kind, most, gave] = [kindOf(track.label), sizeOf(sizeAtMost(video)), sizeOf(sizeNow(video))];
  return {
    ...(backs.length > 0 && { backs: Math.min(backs.length, 20) }),
    ...(nth > 0 && nth <= 20 && { nth }),
    ...(kind && { kind }),
    ...(most && { most }),
    ...(gave && { gave }),
  };
}
