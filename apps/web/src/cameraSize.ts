/** How large the camera's picture is. Browsers give more about a camera, such as its name and id: that isn't read here, and only looked at in sendDarts/backCamera.ts. */

export interface PictureSize {
  width: number;
  height: number;
  /** Pictures a second. Not every browser says. */
  fps?: number;
}

/**
 * Browsers often give 640x480 when no size is asked for. The model looks at a 640 px square with the board's
 * double ring about 483 px across; at 1080p the board has that detail once it fills about 45% of the short
 * side. A larger frame would only be scaled down. "ideal" lets a camera without this size give what it has.
 */
export const CAMERA_SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } };
/** For a board session, and with ?measure: to find out whether a phone gives this to a page, and what it costs. */
export const LARGE_SIZE = { width: { ideal: 3840 }, height: { ideal: 2160 } };
/** The picture itself changes a moment after the camera has said yes. */
const CHANGES_WITHIN_MS = 5000;

const trackOf = (video: HTMLVideoElement | null) =>
  (video?.srcObject as MediaStream | null | undefined)?.getVideoTracks()[0] ?? null;
const withFps = (width: number, height: number, fps: number | undefined): PictureSize => ({
  ...{ width, height },
  ...(fps !== undefined && { fps: Math.round(fps) }),
});

/** The picture now. Null while there is none. */
export function sizeNow(video: HTMLVideoElement | null): PictureSize | null {
  if (!video?.videoWidth) return null;
  return withFps(video.videoWidth, video.videoHeight, trackOf(video)?.getSettings().frameRate);
}

/** The largest that the camera says it can give. Null when the browser doesn't say. */
export function sizeAtMost(video: HTMLVideoElement | null): PictureSize | null {
  const track = trackOf(video);
  try {
    // Not in every browser.
    const can = (track as { getCapabilities?: () => MediaTrackCapabilities } | null)?.getCapabilities?.();
    const [width, height] = [can?.width?.max, can?.height?.max];
    return width && height ? withFps(width, height, can?.frameRate?.max) : null;
  } catch {
    // The camera log asks this in between two looks: an error here would cost a dart.
    return null;
  }
}

/** "muted": no picture now. A browser can do that for a moment by itself, for example while a setting changes. */
export type CameraGives = "picture" | "muted" | "ended";

export function cameraGives(video: HTMLVideoElement | null): CameraGives {
  const track = trackOf(video);
  if (track?.readyState !== "live") return "ended";
  return track.muted ? "muted" : "picture";
}

/** Asks the running camera for a larger picture, or for the usual one again. Rejects when it refuses. */
export async function askCamera(video: HTMLVideoElement | null, large: boolean): Promise<void> {
  const track = trackOf(video);
  if (!video || !track) throw new DOMException("no camera", "NotFoundError");
  const changed = new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener("resize", done);
      resolve();
    };
    const timer = setTimeout(done, CHANGES_WITHIN_MS);
    video.addEventListener("resize", done);
  });
  await track.applyConstraints(large ? LARGE_SIZE : CAMERA_SIZE);
  await changed;
}
