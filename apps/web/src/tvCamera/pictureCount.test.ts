import { expect, it, vi } from "vitest";
import { countPictures } from "./pictureCount";

/** A video in a browser that counts by itself, that only calls, or that does neither. */
function setup({ counts, calls }: { counts: boolean; calls: boolean }) {
  const callbacks = new Map<number, () => void>();
  let handles = 0;
  let total = 0;
  const video = {
    // Runs on, whatever the picture does.
    get currentTime() {
      return performance.now();
    },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: total }),
    ...(calls && {
      requestVideoFrameCallback: (cb: () => void) => (callbacks.set(++handles, cb), handles),
      cancelVideoFrameCallback: (handle: number) => void callbacks.delete(handle),
    }),
  };
  return {
    count: countPictures(video as unknown as HTMLVideoElement),
    waiting: () => callbacks.size,
    picture: () => {
      if (counts) total++;
      const now = [...callbacks.values()];
      callbacks.clear();
      for (const cb of now) cb();
    },
  };
}

it.each([
  ["Chrome", { counts: true, calls: true }],
  ["Firefox, which says 0 for a live video", { counts: false, calls: true }],
  ["an older Safari", { counts: true, calls: false }],
])("goes up with every new picture, and stands still when the picture does: %s", (_, browser) => {
  const { count, picture } = setup(browser);
  let before = 0;
  for (let i = 0; i < 5; i++) {
    picture();
    expect(count.now()).toBeGreaterThan(before);
    before = count.now()!;
    expect(count.now()).toBe(before);
  }
});

it("says that it can't count, instead of using the clock", () => {
  const { count, picture } = setup({ counts: false, calls: false });
  picture();
  expect(count.now()).toBeNull();
  expect(() => count.stop()).not.toThrow();
  expect(setup({ counts: false, calls: true }).count.now()).toBe(0);
});

it("asks for no more calls than it needs, and for none afterwards", () => {
  const chrome = setup({ counts: true, calls: true });
  chrome.picture();
  expect(chrome.waiting()).toBe(0);
  const firefox = setup({ counts: false, calls: true });
  firefox.picture();
  expect(firefox.waiting()).toBe(1);
  firefox.count.stop();
  expect(firefox.waiting()).toBe(0);
  vi.restoreAllMocks();
});
