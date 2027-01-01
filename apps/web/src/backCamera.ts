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
/** A phone can need a moment to let go of the one before. */
const AGAIN_MS = [0, 500, 1500];
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Of these the largest picture was asked for when they were opened. Asking again would only take time. */
const large = new WeakSet<object>();
export const isAskedLarge = (video: HTMLVideoElement): boolean =>
  video.srcObject !== null && large.has(video.srcObject);

async function openThis(id: string, size: Size): Promise<MediaStream> {
  const opens = navigator.mediaDevices.getUserMedia({
    video: { deviceId: { exact: id }, ...size },
    audio: false,
  });
  let isLate = false;
  const stream = await Promise.race([opens, wait(OPENS_MS).then(() => null)]);
  if (!stream) {
    isLate = true;
    void opens.then((s) => isLate && stop(s)).catch(() => undefined);
    throw new Error("The camera doesn't open");
  }
  if (stream.getVideoTracks()[0]?.getSettings().facingMode === "user") {
    stop(stream);
    throw new Error("That one is on the front");
  }
  if (size === LARGE_SIZE) large.add(stream);
  return stream;
}

/**
 * The camera on the back that the browser chooses, or the main one when that was another one. Whatever goes wrong with
 * choosing, it ends with the one that the browser chooses. `small`: the usual picture, and not the largest.
 */
export async function openBackCamera(small: boolean): Promise<MediaStream> {
  const size = small ? usualCamera.size : LARGE_SIZE;
  const first = await usualCamera.open();
  const track = first.getVideoTracks()[0];
  const better = track ? await betterThan(track, size).catch(() => null) : null;
  if (better === null) return first;
  // Most phones only open one at a time.
  stop(first);
  try {
    return await openThis(better, size);
  } catch {
    let failed: unknown;
    for (const ms of AGAIN_MS) {
      await wait(ms);
      try {
        return await usualCamera.open();
      } catch (e) {
        failed = e;
      }
    }
    throw failed;
  }
}

/** For games: the model looks at a small copy, so the largest picture would only take memory. The same function each time. */
export const openGameCamera = (): Promise<MediaStream> => openBackCamera(true);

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
