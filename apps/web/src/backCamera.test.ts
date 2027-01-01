import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aboutCamera, isAskedLarge, openBackCamera, openGameCamera } from "./backCamera";
import { CAMERA_SIZE, LARGE_SIZE } from "./cameraSize";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

interface Cam {
  label: string;
  faces?: "environment" | "user";
  max?: [number, number];
}
const USUAL = { facingMode: "environment", ...CAMERA_SIZE };

/** A phone with these cameras, of which the browser chooses `chooses`. `opens`: what happens when one is asked for by its id. */
function phone(cams: Cam[], chooses: number, opens: (id: number) => "yes" | "no" | "never" = () => "yes") {
  const asked: MediaTrackConstraints[] = [];
  const on = new Set<number>();
  let looked = 0;
  let busyFor = 0;
  const canOf = ({ faces, max }: Cam) => ({
    ...(faces && { facingMode: [faces] }),
    ...(max && { width: { max: max[0] }, height: { max: max[1] } }),
  });
  const stream = (i: number) => {
    on.add(i);
    const track = {
      label: cams[i]!.label,
      stop: () => void on.delete(i),
      getSettings: () => ({ deviceId: `id-${i}`, facingMode: cams[i]!.faces }),
      getCapabilities: () => canOf(cams[i]!),
    };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: ({ video }: { video: MediaTrackConstraints }) => {
        asked.push(video);
        const id = (video.deviceId as { exact: string } | undefined)?.exact;
        if (id === undefined)
          return asked.length > 1 && busyFor-- > 0
            ? Promise.reject(new DOMException("", "NotReadableError"))
            : Promise.resolve(stream(chooses));
        const i = Number(id.slice(3));
        const how = opens(i);
        if (how === "never") return new Promise(() => undefined);
        return how === "yes" ? Promise.resolve(stream(i)) : Promise.reject(new DOMException("", "NotReadableError"));
      },
      enumerateDevices: () => {
        looked++;
        return Promise.resolve([
          { kind: "audioinput", label: "a microphone", deviceId: "sound" },
          ...cams.map((cam, i) => ({
            ...{ kind: "videoinput", label: cam.label, deviceId: `id-${i}`, getCapabilities: () => canOf(cam) },
          })),
        ]);
      },
    },
  });
  const open = async (small = false) => {
    const opening = openBackCamera(small);
    opening.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    return opening;
  };
  return { asked, on, open, looked: () => looked, busy: (times: number) => void (busyFor = times) };
}
const WIDE: Cam = { label: "camera2 2, facing back", faces: "environment", max: [4000, 3000] };
const MAIN: Cam = { label: "camera2 0, facing back", faces: "environment", max: [4080, 3060] };
const FRONT: Cam = { label: "camera2 1, facing front", faces: "user", max: [3840, 2160] };
const videoOf = (srcObject: MediaStream) =>
  ({ srcObject, videoWidth: 3840, videoHeight: 2160 }) as unknown as HTMLVideoElement;

it("takes the main camera of a phone with several on the back, in its largest picture", async () => {
  const p = phone([WIDE, FRONT, MAIN], 0);
  const stream = await p.open();
  expect(p.asked).toEqual([USUAL, { deviceId: { exact: "id-2" }, ...LARGE_SIZE }]);
  // The first one is let go.
  expect([...p.on]).toEqual([2]);
  expect(isAskedLarge(videoOf(stream))).toBe(true);
  // Names in another language: the browser says itself where a camera is.
  const other = phone(
    [WIDE, FRONT, MAIN].map((c, i) => ({ ...c, label: `camera2 ${[2, 1, 0][i]}, hinten` })),
    0,
  );
  await other.open();
  expect([...other.on]).toEqual([2]);
  // A little smaller than the other one, and still as large as is asked for. Or neither of them is.
  for (const [wide, main] of [
    [
      [4096, 3072],
      [4000, 3000],
    ],
    [
      [2592, 1944],
      [1920, 1080],
    ],
  ] as [number, number][][]) {
    const q = phone(
      [
        { ...WIDE, max: wide! },
        { ...MAIN, max: main! },
      ],
      0,
    );
    await q.open();
    expect([...q.on]).toEqual([1]);
  }
  // After the browser closed the page it asks for less.
  const small = phone([WIDE, MAIN], 0);
  expect(isAskedLarge(videoOf(await small.open(true)))).toBe(false);
  expect(small.asked[1]).toEqual({ deviceId: { exact: "id-1" }, ...CAMERA_SIZE });
});

it("changes nothing on an iPhone, in a browser that names its cameras otherwise, or when the choice was good", async () => {
  const iPhone = ["Back Ultra Wide Camera", "Front Camera", "Back Camera", "Back Triple Camera"];
  for (const [cams, chooses] of [
    [iPhone.map((label): Cam => ({ label, faces: label === "Front Camera" ? "user" : "environment" })), 3],
    [[{ label: "Camera 2, Facing back" }, { label: "Camera 0, Facing back" }], 0],
    [[WIDE, FRONT, MAIN], 2],
    [[{ label: "" }], 0],
  ] as const) {
    const p = phone([...cams], chooses);
    await p.open();
    expect(p.asked).toEqual([USUAL]);
    expect([...p.on]).toEqual([chooses]);
    expect(p.looked()).toBe(0);
  }
});

it("leaves a webcam of a PC as it is, and the one that somebody chose of two", async () => {
  const webcam = (label: string): Cam => ({ label, max: [1280, 960] });
  for (const [cams, chooses] of [
    [[webcam("Anna's USB Webcam (046d:085e)")], 0],
    [[webcam("Integrated Camera (13d3:5271)"), webcam("Logitech BRIO (046d:085e)")], 1],
    [[webcam("OBS Virtual Camera"), webcam("Back camera for darts")], 1],
  ] as const) {
    const p = phone([...cams], chooses);
    const stream = openGameCamera();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(p.asked).toEqual([USUAL]);
    expect([[...p.on], p.looked()]).toEqual([[chooses], 0]);
    // Nothing of its name is said, only how large its picture is.
    const said = await aboutCamera({ ...videoOf(await stream), videoWidth: 1280, videoHeight: 960 });
    expect(said).toMatchObject({ gave: { width: 1280, height: 960 }, most: { width: 1280, height: 960 } });
    expect(JSON.stringify(said)).not.toMatch(/Anna|USB|046d|BRIO|darts|id-/);
  }
});

it("takes the main camera for a game in its usual size, also one that gives no more than that", async () => {
  const p = phone([WIDE, { ...MAIN, max: [1920, 1080] }], 0);
  const stream = openGameCamera();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(p.asked).toEqual([USUAL, { deviceId: { exact: "id-1" }, ...CAMERA_SIZE }]);
  expect([...p.on]).toEqual([1]);
  expect(isAskedLarge(videoOf(await stream))).toBe(false);
  const smaller = phone([WIDE, { ...MAIN, max: [1280, 720] }], 0);
  await smaller.open(true);
  expect([...smaller.on]).toEqual([0]);
});

it("never takes one on the front, or one that can't give what the other one can", async () => {
  for (const cams of [
    [WIDE, FRONT],
    [WIDE, { ...MAIN, max: [1920, 1080] as [number, number] }],
    [WIDE, { ...MAIN, faces: "user" as const }],
  ]) {
    const p = phone(cams, 0);
    await p.open();
    expect(p.asked).toEqual([USUAL]);
  }
});

it("goes back to the browser's own choice when the main one doesn't open", async () => {
  for (const how of ["no", "never"] as const) {
    const p = phone([WIDE, MAIN], 0, () => how);
    // The phone hasn't let go of the first one yet.
    p.busy(2);
    await p.open();
    expect([...p.on]).toEqual([0]);
    expect(p.asked.at(-1)).toEqual(USUAL);
    expect(p.asked).toHaveLength(5);
  }
});

it("says of the camera only what kind it is, which one, and its sizes", async () => {
  const about = async (cams: Cam[], chooses: number) => {
    const p = phone(cams, chooses);
    return aboutCamera(videoOf(await p.open()));
  };
  const gave = { width: 3840, height: 2160 };
  expect(await about([WIDE, FRONT, MAIN], 0)).toEqual({
    ...{ backs: 2, nth: 1, kind: "main", gave },
    most: { width: 4080, height: 3060 },
  });
  // It can be a wide-angle one or a telephoto one: Android doesn't say.
  const second = phone([WIDE, { ...MAIN, max: [1920, 1080] }], 0);
  expect(await aboutCamera(videoOf(await second.open()))).toMatchObject({ backs: 2, nth: 2 });
  for (const [label, kind] of [
    ["Back Camera", "main"],
    ["Back Ultra Wide Camera", "wide-angle"],
    ["Back Telephoto Camera", "telephoto"],
    ["Back Dual Wide Camera", "switches"],
    ["Back Triple Camera", "switches"],
    ["Anna's iPhone Camera", undefined],
  ] as const) {
    const said = (await about([{ label }], 0))!;
    expect([label, said.kind]).toEqual([label, kind]);
    expect(JSON.stringify(said)).not.toMatch(/Anna|id-|label/);
  }
});
