import { expect, it, vi } from "vitest";
import { deviceOf } from "./trainingSession";

const videoWith = (srcObject: object | null, videoWidth = 1280) =>
  ({ srcObject, videoWidth }) as unknown as HTMLVideoElement;

it("asks what kind of phone it is only of the owner's own, and after a yes to a text that named it", async () => {
  const told = (text: number) => ({ told: { text, ai: null } });
  for (const [mine, names] of [
    [{}, true],
    [{ visitor: true, ...told(3) }, true],
    [{ link: true, ...told(3) }, true],
    [{ visitor: true, ...told(2) }, false],
    [{ link: true }, false],
    [null, false],
  ] as const) {
    const ask = vi.fn(() => Promise.resolve({ system: "Windows" as const }));
    const video = videoWith({});
    const device = deviceOf(mine, () => video, ask);
    device();
    await Promise.resolve();
    expect([ask.mock.calls.length > 0, device()], JSON.stringify(mine)).toEqual([
      names,
      names ? { system: "Windows" } : null,
    ]);
  }
});

it("asks once for each camera that is on, and goes on without an answer", async () => {
  let video: HTMLVideoElement | null = null;
  const ask = vi.fn(() => Promise.resolve({ system: "iOS" as const }));
  const device = deviceOf({}, () => video, ask);
  expect([device(), ask.mock.calls.length]).toEqual([null, 0]);
  // Before its first picture nobody knows how large that is.
  video = videoWith({}, 0);
  expect([device(), ask.mock.calls.length]).toEqual([null, 0]);
  video = videoWith({});
  device();
  await Promise.resolve();
  for (let i = 0; i < 3; i++) expect(device()).toEqual({ system: "iOS" });
  expect(ask).toHaveBeenCalledTimes(1);
  video = videoWith({});
  ask.mockRejectedValueOnce(new Error("no"));
  expect(device()).toBeNull();
  await Promise.resolve();
  expect([device(), ask.mock.calls.length]).toEqual([null, 2]);
});
