/** When the phone draws a picture for the TV. */
import type { DetectionResult } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OnTv } from "./onTv";

const { reportError, sending, close, events } = vi.hoisted(() => ({
  ...{ reportError: vi.fn(), sending: vi.fn(), close: vi.fn() },
  events: { up: () => {}, lost: () => {} },
}));
vi.mock("../errors", () => ({ reportError }));
vi.mock("./videoLink", () => ({
  videoLink: (_stream: unknown, given: typeof events) => {
    Object.assign(events, given);
    return {
      ...{ offer: () => Promise.resolve("v=0"), answered: () => Promise.resolve(), sent: () => Promise.resolve(0) },
      ...{ sending, close },
    };
  },
}));

const drawImage = vi.fn<(...args: unknown[]) => void>();
const track = { requestFrame: vi.fn(), stop: vi.fn(), contentHint: "" };
const captureStream = vi.fn(() => ({ getVideoTracks: () => [track] }));
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  drawImage.mockReset();
  track.contentHint = "";
  vi.stubGlobal("CanvasCaptureMediaStreamTrack", { prototype: { requestFrame: null } });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    createElement: () => ({ getContext: () => ({ drawImage }), captureStream }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A phone in a game with a screen in the room, whose camera sees the board. `boards`: of the phone and the screen. */
function phone(backend: "webgpu" | "wasm", inFirefox = false, boards: [number, number] | [] = []) {
  const onTv = new OnTv("ROOM1");
  // A camera of 30 pictures a second.
  let frozen: number | null = null;
  const camera = { muted: false };
  const video = {
    videoWidth: 1920,
    srcObject: { getVideoTracks: () => [camera] },
    getVideoPlaybackQuality: () => ({
      totalVideoFrames: inFirefox ? 0 : (frozen ?? Math.floor(performance.now() / 33) + 1),
    }),
    get currentTime() {
      return performance.now() / 1000;
    },
    ...(inFirefox && {
      requestVideoFrameCallback: (cb: () => void) => {
        const timer = setInterval(() => {
          if (frozen !== null) return;
          clearInterval(timer);
          cb();
        }, 33);
        return Number(timer);
      },
      cancelVideoFrameCallback: (handle: number) => clearInterval(handle),
    }),
  } as unknown as HTMLVideoElement;
  const received = (m: object) => onTv.received(m as ServerMessage);
  onTv.camera(true, "ready");
  onTv.connected(() => undefined);
  onTv.turn(true);
  received({ type: "welcome", clientId: "me", video: true });
  const members = [
    { clientId: "me", role: "camera", camera: { status: "watching", video: true } },
    { clientId: "tv", role: "scoreboard" },
  ].map((m, i) => ({ ...m, ...(boards[i] && { board: boards[i] }) }));
  received({ type: "members", members });
  const state = (legWinner: number | null, id = "g") =>
    received({ type: "state", seq: 1, game: { id, summary: { finished: false, legWinner } } });
  state(null);
  const calibration = [
    { x: 960, y: 240 },
    { x: 960, y: 840 },
    { x: 660, y: 540 },
    { x: 1260, y: 540 },
  ];
  const look = () =>
    onTv.look(
      { boardFound: true, calibration, frame: { width: 1920, height: 1080 }, backend } as unknown as DetectionResult,
      video,
    );
  look();
  drawImage.mockClear();
  return {
    ...{ onTv, look, state, camera },
    freeze: (on: boolean) => (frozen = on ? Math.floor(performance.now() / 33) + 1 : null),
  };
}

it("draws one picture right after each look when the model keeps the page busy, so that they come evenly", () => {
  const { look } = phone("wasm");
  // The browser takes none by itself: with a number a second it would leave some out.
  expect(captureStream).toHaveBeenCalledExactlyOnceWith(0);
  expect(track.contentHint).toBe("detail");
  track.requestFrame.mockClear();
  for (let i = 0; i < 10; i++) {
    // In a real page nothing else gets a turn during a look.
    vi.advanceTimersByTime(200);
    expect(drawImage).toHaveBeenCalledTimes(i);
    look();
    expect([drawImage.mock.calls.length, track.requestFrame.mock.calls.length]).toEqual([i + 1, i + 1]);
  }
});

it("in a match between two homes only calls a screen at its own board", () => {
  const { look } = phone("wasm", false, [1, 2]);
  look();
  expect(captureStream).not.toHaveBeenCalled();
  expect(drawImage).not.toHaveBeenCalled();
  phone("wasm", false, [2, 2]);
  expect(captureStream).toHaveBeenCalledOnce();
});

it("leaves it to the browser which pictures it takes when it can't be asked, as in Firefox", () => {
  vi.stubGlobal("CanvasCaptureMediaStreamTrack", undefined);
  const { look } = phone("wasm");
  expect(captureStream).toHaveBeenCalledExactlyOnceWith(15);
  look();
  expect([drawImage.mock.calls.length, track.requestFrame.mock.calls.length]).toEqual([1, 0]);
  expect(reportError).not.toHaveBeenCalled();
});

it("starts small again after the picture dropped out, and sharp again in the next game", () => {
  const { state } = phone("wasm");
  const again = () => {
    track.contentHint = "";
    events.up();
    events.lost();
    return track.contentHint;
  };
  expect(track.contentHint).toBe("detail");
  expect(again()).toBe("");
  expect(captureStream).toHaveBeenCalledTimes(2);
  expect(again()).toBe("");
  expect(captureStream).toHaveBeenCalledTimes(3);
  // The third time is the last one in this game.
  again();
  expect(captureStream).toHaveBeenCalledTimes(3);
  state(null, "next");
  expect(captureStream).toHaveBeenCalledTimes(4);
  expect(track.contentHint).toBe("detail");
});

it.each(["wasm", "webgpu"] as const)("sends no black picture during a phone call: %s", (backend) => {
  const { onTv, look, camera } = phone(backend);
  camera.muted = true;
  // The model can still look, and the board was in the picture a moment ago.
  for (let i = 0; i < 3; i++) {
    look();
    vi.advanceTimersByTime(200);
  }
  expect(drawImage).not.toHaveBeenCalled();
  // Also when the browser goes on counting pictures.
  vi.advanceTimersByTime(1000);
  expect(onTv.current().tv).toEqual({ is: "stopped", why: "paused" });
  camera.muted = false;
  vi.advanceTimersByTime(200);
  look();
  expect(drawImage).toHaveBeenCalled();
});

it("draws 15 a second beside the looks when the page goes on during a look", () => {
  const { look } = phone("webgpu");
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(125);
    const before = drawImage.mock.calls.length;
    look();
    expect(drawImage).toHaveBeenCalledTimes(before);
  }
  expect(drawImage.mock.calls.length).toBeGreaterThanOrEqual(17);
  expect(drawImage.mock.calls.length).toBeLessThanOrEqual(19);
});

it("draws nothing while the pictures are held back, after someone turned it off, or after an error", () => {
  const { onTv, look, state } = phone("wasm");
  state(0);
  vi.advanceTimersByTime(300);
  expect(sending).toHaveBeenLastCalledWith(false);
  look();
  expect(drawImage).not.toHaveBeenCalled();
  state(null);
  look();
  expect(drawImage).toHaveBeenCalledTimes(1);

  drawImage.mockImplementation(() => {
    throw new DOMException("192.168.7.7", "InvalidStateError");
  });
  look();
  // The connection goes, and the look itself is fine.
  expect(close).toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalled();
  expect((reportError.mock.calls.at(-1)![0] as Error).message).toBe(
    "Camera on the TV: drawing the picture failed (InvalidStateError)",
  );
  onTv.turn(false);
  drawImage.mockClear();
  look();
  vi.advanceTimersByTime(1000);
  expect(drawImage).not.toHaveBeenCalled();
});

it.each([false, true])("still sees that the camera stands still, and that it goes on. In Firefox: %s", (inFirefox) => {
  const { onTv, freeze } = phone("wasm", inFirefox);
  vi.advanceTimersByTime(3000);
  expect(onTv.current().tv.is).toBe("connecting");
  freeze(true);
  vi.advanceTimersByTime(1500);
  expect(onTv.current().tv).toEqual({ is: "stopped", why: "paused" });
  freeze(false);
  vi.advanceTimersByTime(100);
  expect(onTv.current().tv.is).not.toBe("stopped");
});
