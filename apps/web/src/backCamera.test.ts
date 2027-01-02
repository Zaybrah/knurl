import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Cameras from "./backCamera";
import { CAMERA_SIZE, LARGE_SIZE } from "./cameraSize";

let page: EventTarget & { visibilityState: string };
/** Somebody looks at another app, or is back. */
const looks = (here: boolean) => {
  page.visibilityState = here ? "visible" : "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
};
const kept = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers();
  kept.clear();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});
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

/** The page remembers what it found out about the cameras until it's loaded again. */
let cameras: typeof Cameras;

/** The page is loaded anew on a phone with these cameras, of which the browser chooses `chooses`. `opens`: what happens when one is asked for by its id. */
async function phone(
  cams: Cam[],
  chooses: number,
  opens: (id: number, nth: number) => "yes" | "no" | "never" = () => "yes",
) {
  vi.resetModules();
  cameras = await import("./backCamera");
  const asked: MediaTrackConstraints[] = [];
  const on = new Set<number>();
  /** The most that were on at the same time. */
  let most = 0;
  let looked = 0;
  let busyUntil = 0;
  /** After each request for one by its id the browser's own choice is refused for so long. */
  let busyAfter = 0;
  let busyFor = 0;
  const canOf = ({ faces, max }: Cam) => ({
    ...(faces && { facingMode: [faces] }),
    ...(max && { width: { max: max[0] }, height: { max: max[1] } }),
  });
  const stream = (i: number) => {
    on.add(i);
    most = Math.max(most, on.size);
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
          return asked.length > 1 && (busyFor-- > 0 || performance.now() < busyUntil)
            ? Promise.reject(new DOMException("", "NotReadableError"))
            : Promise.resolve(stream(chooses));
        const i = Number(id.slice(3));
        busyUntil = Math.max(busyUntil, performance.now() + busyAfter);
        const how = opens(i, asked.filter((a) => a.deviceId).length);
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
    const opening = cameras.openBackCamera(small);
    opening.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    return opening;
  };
  return {
    ...{ asked, on, open, looked: () => looked, most: () => most, busy: (times: number) => void (busyFor = times) },
    /** From the second request on the browser's own choice is refused for so long. */
    busyFor: (ms: number) => void (busyUntil = performance.now() + ms),
    busyAfterEach: (ms: number) => void (busyAfter = ms),
    /** How often one was asked for by its id. */
    main: () => asked.filter((a) => a.deviceId).length,
  };
}
const WIDE: Cam = { label: "camera2 2, facing back", faces: "environment", max: [4000, 3000] };
const MAIN: Cam = { label: "camera2 0, facing back", faces: "environment", max: [4080, 3060] };
const FRONT: Cam = { label: "camera2 1, facing front", faces: "user", max: [3840, 2160] };
const videoOf = (srcObject: MediaStream) =>
  ({ srcObject, videoWidth: 3840, videoHeight: 2160 }) as unknown as HTMLVideoElement;

it("takes the main camera of a phone with several on the back, in its largest picture", async () => {
  const p = await phone([WIDE, FRONT, MAIN], 0);
  const stream = await p.open();
  expect(p.asked).toEqual([USUAL, { deviceId: { exact: "id-2" }, ...LARGE_SIZE }]);
  // The first one is let go.
  expect([...p.on]).toEqual([2]);
  expect(cameras.isAskedLarge(videoOf(stream))).toBe(true);
  // Names in another language: the browser says itself where a camera is.
  const other = await phone(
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
    const q = await phone(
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
  const small = await phone([WIDE, MAIN], 0);
  expect(cameras.isAskedLarge(videoOf(await small.open(true)))).toBe(false);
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
    const p = await phone([...cams], chooses);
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
    const p = await phone([...cams], chooses);
    const stream = cameras.openGameCamera();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(p.asked).toEqual([USUAL]);
    expect([[...p.on], p.looked()]).toEqual([[chooses], 0]);
    // Nothing of its name is said, only how large its picture is.
    const said = await cameras.aboutCamera({ ...videoOf(await stream), videoWidth: 1280, videoHeight: 960 });
    expect(said).toMatchObject({ gave: { width: 1280, height: 960 }, most: { width: 1280, height: 960 } });
    expect(JSON.stringify(said)).not.toMatch(/Anna|USB|046d|BRIO|darts|id-/);
  }
});

it("takes the main camera for a game in its usual size, also one that gives no more than that", async () => {
  const p = await phone([WIDE, { ...MAIN, max: [1920, 1080] }], 0);
  const stream = cameras.openGameCamera();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(p.asked).toEqual([USUAL, { deviceId: { exact: "id-1" }, ...CAMERA_SIZE }]);
  expect([...p.on]).toEqual([1]);
  expect(cameras.isAskedLarge(videoOf(await stream))).toBe(false);
  const smaller = await phone([WIDE, { ...MAIN, max: [1280, 720] }], 0);
  await smaller.open(true);
  expect([...smaller.on]).toEqual([0]);
});

it("never takes one on the front, or one that can't give what the other one can", async () => {
  for (const cams of [
    [WIDE, FRONT],
    [WIDE, { ...MAIN, max: [1920, 1080] as [number, number] }],
    [WIDE, { ...MAIN, faces: "user" as const }],
  ]) {
    const p = await phone(cams, 0);
    await p.open();
    expect(p.asked).toEqual([USUAL]);
  }
});

it("goes back to the browser's own choice when the main one doesn't open", async () => {
  // Only the one that gave no answer is remembered: after a refusal it can open the next time.
  for (const [how, asks, remembers] of [
    ["no", 4, 0],
    ["never", 1, 1],
  ] as const) {
    kept.clear();
    const p = await phone([WIDE, MAIN], 0, () => how);
    // The phone hasn't let go of the first one yet.
    p.busy(2);
    await p.open();
    expect([[...p.on], p.most()]).toEqual([[0], 1]);
    expect(p.asked.at(-1)).toEqual(USUAL);
    expect(p.asked).toHaveLength(1 + asks + 3);
    expect(kept.size, how).toBe(remembers);
  }
});

it("tries the main one once more when the phone hasn't let go of the first one yet", async () => {
  const p = await phone([WIDE, MAIN], 0, (_, nth) => (nth === 1 ? "no" : "yes"));
  await p.open();
  expect([[...p.on], p.asked.length, kept.size]).toEqual([[1], 3, 0]);
});

it("keeps asking for the main one for 3 seconds after a refusal, and only at the first choice", async () => {
  let until = performance.now() + 2500;
  const p = await phone([WIDE, MAIN], 0, () => (performance.now() < until ? "no" : "yes"));
  const stream = await p.open(true);
  expect([[...p.on], p.main(), p.most()]).toEqual([[1], 4, 1]);
  for (const track of stream.getTracks()) track.stop();
  until = performance.now() + 2500;
  await p.open(true);
  expect([[...p.on], p.main()]).toEqual([[0], 6]);
  // Longer than that isn't worth waiting for.
  until = performance.now() + 3500;
  const other = await phone([WIDE, MAIN], 0, () => (performance.now() < until ? "no" : "yes"));
  await other.open(true);
  expect([[...other.on], other.main()]).toEqual([[0], 4]);
});

it("ends with one camera that works, also when both are busy for a while", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "no");
  p.busyFor(15_000);
  const stream = await p.open();
  expect([[...p.on], p.most(), stream.getVideoTracks()[0]!.label]).toEqual([[0], 1, WIDE.label]);
});

it("tries the main one again the next time when it was only refused", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "no");
  await p.open();
  const next = await phone([WIDE, MAIN], 0);
  await next.open();
  expect([[...p.on], [...next.on]]).toEqual([[0], [1]]);
});

it("remembers for a day that the main one gave no answer, and then tries it again", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "never");
  await p.open();
  // The next time without 10 seconds of waiting.
  const next = await phone([WIDE, MAIN], 0);
  await next.open();
  expect([next.asked, [...next.on]]).toEqual([[USUAL], [0]]);
  await vi.advanceTimersByTimeAsync(24 * 3_600_000);
  const later = await phone([WIDE, MAIN], 0);
  await later.open();
  expect([[...later.on], kept.size]).toEqual([[1], 0]);
  // Not when the clock of the phone was wrong then.
  kept.set("knurl.mainCamera", String(Date.now() + 48 * 3_600_000));
  const other = await phone([WIDE, MAIN], 0);
  await other.open();
  expect([...other.on]).toEqual([1]);
});

it("waits while somebody looks at another app, and doesn't hold that against the main one", async () => {
  const p = await phone([WIDE, MAIN], 0, () => (page.visibilityState === "visible" ? "never" : "no"));
  const opening = cameras.openBackCamera(true);
  p.busyFor(10 * 60_000);
  await vi.advanceTimersByTimeAsync(1000);
  looks(false);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  const asked = p.asked.length;
  await vi.advanceTimersByTimeAsync(3 * 60_000);
  // Nothing is asked for meanwhile.
  expect([p.asked.length, kept.size]).toEqual([asked, 0]);
  p.busyFor(3000);
  looks(true);
  await vi.advanceTimersByTimeAsync(6000);
  expect((await opening).getVideoTracks()[0]!.label).toBe(WIDE.label);
  expect([...p.on]).toEqual([0]);
});

it("asks for the main one again at the next start when it was only refused while nobody saw the page", async () => {
  for (const sees of [false, true]) {
    const p = await phone([WIDE, MAIN], 0, (_, nth) => (nth <= 4 ? "no" : "yes"));
    const opening = cameras.openBackCamera(true);
    await vi.advanceTimersByTimeAsync(1000);
    looks(sees);
    await vi.advanceTimersByTimeAsync(10_000);
    looks(true);
    await vi.advanceTimersByTimeAsync(5000);
    const first = await opening;
    expect([[...p.on], p.main()]).toEqual([[0], 4]);
    // The one that works stays on until the page wants a camera again.
    for (const track of first.getTracks()) track.stop();
    await p.open(true);
    expect([...p.on], sees ? "in view" : "out of view").toEqual([sees ? 0 : 1]);
  }
});

it("gives up after 20 seconds, and the next round begins with trying to get it back", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "no");
  p.busyFor(60_000);
  const opening = cameras.openBackCamera(true).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(await opening).toMatchObject({ again: true });
  const asked = p.asked.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(p.asked).toHaveLength(asked);
  // Somebody is back at the page, and the phone is still busy for a moment.
  p.busyFor(4000);
  await p.open(true);
  expect([...p.on]).toEqual([0]);
});

it("keeps the camera that it gets back, when the main one refuses each time and the first one is busy after that", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "no");
  p.busyAfterEach(30_000);
  const gaveUp = cameras.openBackCamera(true).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(25_000);
  expect([await gaveUp, [...p.on]]).toEqual([expect.objectContaining({ again: true }), []]);
  const asked = p.main();
  // Somebody is back at the page, twice. The camera is there, and nothing closes it for another try.
  for (let i = 0; i < 2; i++) {
    const ending = new AbortController();
    const opening = cameras.openBackCamera(true, ending.signal);
    await vi.advanceTimersByTimeAsync(15_000);
    const stream = await opening;
    expect([[...p.on], p.main()]).toEqual([[0], asked]);
    for (const track of stream.getTracks()) track.stop();
  }
  // Another load tries it again.
  const next = await phone([WIDE, MAIN], 0);
  await next.open();
  expect([...next.on]).toEqual([1]);
});

it("doesn't try the main one again on this page after it refused, also when the first one was back at once", async () => {
  const p = await phone([WIDE, MAIN], 0, () => "no");
  const stream = await p.open(true);
  const asked = p.main();
  // Tapping for a while, and then the camera again.
  for (const track of stream.getTracks()) track.stop();
  p.busyAfterEach(60_000);
  await p.open(true);
  expect([[...p.on], p.main()]).toEqual([[0], asked]);
});

it("opens the main one at once when this page had it before, without opening and closing the first one", async () => {
  const p = await phone([WIDE, MAIN], 0, (_, nth) => (nth === 1 ? "yes" : "no"));
  const stream = await p.open(true);
  expect([[...p.on], p.asked.length]).toEqual([[1], 2]);
  for (const track of stream.getTracks()) track.stop();
  // Another app has it by now. Then it's the first one, and that stays.
  await p.open(true);
  expect(p.asked.slice(2).map((a) => a.deviceId !== undefined)).toEqual([true, true, false]);
  expect([[...p.on], p.most()]).toEqual([[0], 1]);
  const again = await phone([WIDE, MAIN], 0);
  const first = await again.open(true);
  for (const track of first.getTracks()) track.stop();
  await again.open(true);
  expect([again.asked.length, [...again.on]]).toEqual([3, [1]]);
});

it("stops with choosing when the page doesn't want a camera any more, and closes what still opens", async () => {
  for (const after of [0, 200, 3000, 12_000]) {
    kept.clear();
    const p = await phone([WIDE, MAIN], 0, () => "never");
    p.busyFor(13_000);
    const ending = new AbortController();
    const opening = cameras.openBackCamera(true, ending.signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(after);
    ending.abort();
    await vi.advanceTimersByTimeAsync(0);
    const asked = p.asked.length;
    expect(await opening, String(after)).toBeInstanceOf(Error);
    expect([...p.on], String(after)).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect([p.asked.length, [...p.on]], String(after)).toEqual([asked, []]);
  }
  // The newer one goes on by itself. The last round above had found out that the main one doesn't open.
  kept.clear();
  const p = await phone([WIDE, MAIN], 0);
  const old = new AbortController();
  const older = cameras.openBackCamera(true, old.signal).catch((e: unknown) => e);
  old.abort();
  const stream = await p.open(true);
  expect(await older).toBeInstanceOf(Error);
  expect([[...p.on], stream.getVideoTracks()[0]!.label]).toEqual([[1], MAIN.label]);
});

it("says of the camera only what kind it is, which one, and its sizes", async () => {
  const about = async (cams: Cam[], chooses: number) => {
    const p = await phone(cams, chooses);
    return cameras.aboutCamera(videoOf(await p.open()));
  };
  const gave = { width: 3840, height: 2160 };
  expect(await about([WIDE, FRONT, MAIN], 0)).toEqual({
    ...{ backs: 2, nth: 1, kind: "main", gave },
    most: { width: 4080, height: 3060 },
  });
  // It can be a wide-angle one or a telephoto one: Android doesn't say.
  const second = await phone([WIDE, { ...MAIN, max: [1920, 1080] }], 0);
  expect(await cameras.aboutCamera(videoOf(await second.open()))).toMatchObject({ backs: 2, nth: 2 });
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
