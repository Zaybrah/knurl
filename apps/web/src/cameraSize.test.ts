import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { askCamera, cameraLives, CAMERA_SIZE, sizeAtMost, sizeNow } from "./cameraSize";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A video with a camera, as far as this needs it. */
function camera(track: object | null = {}) {
  const asked: MediaTrackConstraints[] = [];
  const all = {
    ...{ readyState: "live", muted: false, getSettings: () => ({ frameRate: 29.97 }) },
    applyConstraints: (c: MediaTrackConstraints) => Promise.resolve(void asked.push(c)),
    ...track,
  };
  const srcObject = { getVideoTracks: () => (track ? [all] : []) };
  const video = Object.assign(new EventTarget(), { videoWidth: 1920, videoHeight: 1080, srcObject });
  return { video: video as unknown as HTMLVideoElement, asked, track: all };
}

it("says how large the picture is, and how large it can be, as far as the browser says so", () => {
  const { video } = camera({
    getCapabilities: () => ({ width: { max: 4032 }, height: { max: 3024 }, frameRate: { max: 59.94 }, deviceId: "id" }),
  });
  expect(sizeNow(video)).toEqual({ width: 1920, height: 1080, fps: 30 });
  expect(sizeAtMost(video)).toEqual({ width: 4032, height: 3024, fps: 60 });
  const older = camera({ getSettings: () => ({}) }).video;
  expect(sizeNow(older)).toEqual({ width: 1920, height: 1080 });
  expect(sizeAtMost(older)).toBeNull();
  expect(sizeAtMost(camera({ getCapabilities: () => ({}) }).video)).toBeNull();
  // Before the first picture.
  expect(sizeNow(Object.assign(camera().video, { videoWidth: 0 }))).toBeNull();
  for (const size of [sizeNow, sizeAtMost]) expect(size(null)).toBeNull();
});

it("knows when the camera gives no picture any more", () => {
  expect(cameraLives(camera().video)).toBe(true);
  expect(cameraLives(camera({ readyState: "ended" }).video)).toBe(false);
  expect(cameraLives(camera({ muted: true }).video)).toBe(false);
  expect(cameraLives(camera(null).video)).toBe(false);
  expect(cameraLives(null)).toBe(false);
});

it("asks for a larger picture and for the usual one, and waits until it is there", async () => {
  const { video, asked } = camera();
  let is = "waits";
  void askCamera(video, true).then(() => (is = "there"));
  await vi.advanceTimersByTimeAsync(4000);
  expect(asked).toEqual([{ width: { ideal: 3840 }, height: { ideal: 2160 } }]);
  expect(is).toBe("waits");
  video.dispatchEvent(new Event("resize"));
  await vi.advanceTimersByTimeAsync(0);
  expect(is).toBe("there");
  // The camera has no other size: then nothing changes.
  void askCamera(video, false).then(() => (is = "the usual one"));
  await vi.advanceTimersByTimeAsync(4900);
  expect(is).toBe("there");
  await vi.advanceTimersByTimeAsync(200);
  expect(is).toBe("the usual one");
  expect(asked[1]).toBe(CAMERA_SIZE);
});

it("says so at once when the camera refuses, or when there is none", async () => {
  const no = () => Promise.reject(new DOMException("", "OverconstrainedError"));
  await expect(askCamera(camera({ applyConstraints: no }).video, true)).rejects.toThrow(
    expect.objectContaining({ name: "OverconstrainedError" }) as Error,
  );
  await expect(askCamera(camera(null).video, true)).rejects.toThrow("no camera");
  await expect(askCamera(null, true)).rejects.toThrow("no camera");
});
