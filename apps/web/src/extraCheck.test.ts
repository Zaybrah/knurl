import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CheckModel, ExtraCheck } from "./extraCheck";
import { NoSuchModel } from "./modelFiles";
import type { Build } from "./onnxRuntime";

let kept: Map<string, string>;
let page: { visibilityState: "visible" | "hidden" };
/** The build of ONNX Runtime that the page uses. */
let build: Build;
beforeEach(() => {
  kept = new Map();
  page = { visibilityState: "visible" };
  build = "asyncify";
  vi.stubGlobal("document", page);
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const note = () => kept.get("knurl.check20");
/** What was waiting to go on after an answer. */
const after = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
const settle = () => after(0);

const input = new Float32Array([7]);
const out = { peaks: new Float32Array([1]), offsets: new Float32Array([2]) };

/** A model that does nothing until the test says so. */
function start() {
  const loads: { on: string; ok: (on?: "webgpu" | "wasm") => Promise<void>; no: (e?: Error) => Promise<void> }[] = [];
  const looks: { input: Float32Array; ok: () => Promise<void>; no: () => Promise<void> }[] = [];
  const released: (() => void)[] = [];
  const failures: string[] = [];
  let holds = false;
  const extra = new ExtraCheck(
    (on) =>
      new Promise<CheckModel>((resolve, reject) => {
        const model = (by: "webgpu" | "wasm"): CheckModel => ({
          on: by,
          run: (input) =>
            new Promise((ok, no) =>
              looks.push({
                input,
                ok: () => (ok(out), settle()),
                no: () => (no(new Error("device lost")), settle()),
              }),
            ),
          release: () => new Promise((gone) => (released.push(gone), holds || gone())),
        });
        loads.push({
          on,
          ok: (by = "wasm") => (resolve(model(by)), settle()),
          no: (e: Error = new Error("out of memory")) => (reject(e), settle()),
        });
      }),
    (e) => failures.push((e as Error).message),
    () => build,
  );
  return { extra, loads, looks, released, failures, slowly: () => (holds = true) };
}
/** One that is ready. */
async function ready() {
  const s = start();
  s.extra.prepare("wasm");
  await s.loads[0]!.ok();
  return s;
}

it("loads its model once, looks, and gives it back when it is closed", async () => {
  const s = start();
  s.extra.prepare("webgpu");
  s.extra.prepare("webgpu");
  expect(s.loads.map((l) => l.on)).toEqual(["webgpu"]);
  expect(s.extra.ready).toBe(false);
  await after(1500);
  // Another one can run it than was asked for.
  await s.loads[0]!.ok("wasm");
  expect([s.extra.ready, s.extra.loaded]).toEqual([true, { ms: 1500, on: "wasm" }]);
  const look = s.extra.run(input);
  expect(s.looks[0]!.input).toBe(input);
  await s.looks[0]!.ok();
  expect(await look).toBe(out);
  s.extra.close();
  expect([s.extra.ready, note()]).toEqual([false, undefined]);
  await settle();
  expect([s.released.length, s.extra.current(), s.failures]).toEqual([1, null, []]);
  await expect(s.extra.run(input)).rejects.toThrow("closed");
  // And back when it is needed again.
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(2);
});

it("closes by itself when nobody uses it, but not while it looks", async () => {
  const unused = await ready();
  await after(9999);
  expect(unused.extra.ready).toBe(true);
  await after(1);
  expect([unused.extra.ready, unused.extra.current()]).toEqual([false, null]);
  const s = await ready();
  await after(9000);
  const look = s.extra.run(input);
  await after(12_000);
  expect(s.extra.ready).toBe(true);
  await s.looks[0]!.ok();
  await look;
  await after(9999);
  expect(s.extra.ready).toBe(true);
  await after(1);
  expect([s.extra.ready, s.released.length, s.extra.current(), s.failures]).toEqual([false, 1, null, []]);
});

it("never has two of them: a look that still runs ends first, and one that comes too late goes at once", async () => {
  const s = await ready();
  const look = s.extra.run(input);
  s.extra.close();
  await expect(look).rejects.toThrow("closed");
  await settle();
  s.extra.prepare("wasm");
  expect([s.released.length, s.loads.length]).toEqual([0, 1]);
  await s.looks[0]!.ok();
  expect(s.released).toHaveLength(1);
  s.extra.prepare("wasm");
  s.extra.close();
  await settle();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(2);
  await s.loads[1]!.ok();
  expect([s.released.length, s.extra.ready]).toEqual([2, false]);
  // Also while its memory is given back.
  s.slowly();
  s.extra.prepare("wasm");
  await s.loads[2]!.ok();
  s.extra.close();
  await settle();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(3);
  s.released.at(-1)!();
  await settle();
  s.extra.prepare("wasm");
  expect([s.loads.length, s.failures]).toEqual([4, []]);
});

describe("when it doesn't work", () => {
  it("tries again after half a minute, and gives up after three times", async () => {
    const s = start();
    for (const n of [1, 2, 3]) {
      s.extra.prepare("wasm");
      expect(s.loads).toHaveLength(n);
      await s.loads.at(-1)!.no();
      expect(s.extra.current()).toBe(n < 3 ? "failed" : "gave-up");
      await after(29_999);
      s.extra.prepare("wasm");
      expect(s.loads).toHaveLength(n);
      await after(1);
    }
    s.extra.prepare("wasm");
    expect(s.loads).toHaveLength(3);
    expect(s.failures).toEqual(Array(3).fill("out of memory"));
    expect(note()).toBeUndefined();
  });

  it("says nothing any more once a check was done, and counts from the beginning", async () => {
    const s = start();
    const heard: unknown[] = [];
    s.extra.subscribe(() => heard.push(s.extra.current()));
    for (let i = 0; i < 4; i++) {
      s.extra.prepare("wasm");
      await s.loads.at(-1)!.no();
      await after(30_000);
      s.extra.prepare("wasm");
      await s.loads.at(-1)!.ok();
      s.extra.worked();
      s.extra.close();
      await after(30_000);
    }
    expect(heard).toEqual(Array(4).fill(["failed", null]).flat());
  });

  it("ends a look that fails, or that never answers", async () => {
    for (const [ends, message] of [
      [(s: Awaited<ReturnType<typeof ready>>) => s.looks[0]!.no(), "device lost"],
      [() => after(20_000), "it doesn't answer"],
    ] as const) {
      const s = await ready();
      const look = s.extra.run(input);
      const ended = expect(look).rejects.toThrow("closed");
      await ends(s);
      await ended;
      expect([s.extra.current(), s.failures, note()]).toEqual(["failed", [message], undefined]);
    }
  });

  it("doesn't wait for ever until it starts, and lets go of it when it comes after all", async () => {
    const s = start();
    s.extra.prepare("wasm");
    await after(119_999);
    expect(s.extra.current()).toBeNull();
    await after(1);
    expect([s.extra.current(), s.failures]).toEqual(["failed", ["it didn't start"]]);
    await s.loads[0]!.ok();
    expect([s.extra.ready, s.released.length, s.extra.current()]).toEqual([false, 1, "failed"]);
  });

  it("hears nothing of a load or a look that failed after it was closed", async () => {
    const s = start();
    s.extra.prepare("wasm");
    s.extra.close();
    await s.loads[0]!.no();
    expect([s.extra.current(), s.failures]).toEqual([null, []]);
    const looking = await ready();
    looking.extra.run(input).catch(() => undefined);
    looking.extra.close();
    await looking.looks[0]!.no();
    expect([looking.extra.current(), looking.failures, looking.released.length]).toEqual([null, [], 1]);
  });

  it("doesn't try again on a server without the model, and that is no error", async () => {
    const s = start();
    s.extra.prepare("wasm");
    await s.loads[0]!.no(new NoSuchModel());
    await after(3_600_000);
    s.extra.prepare("wasm");
    expect([s.extra.current(), s.loads.length, s.failures]).toEqual(["missing", 1, []]);
  });
});

describe("a page that is put away", () => {
  it("doesn't load it while nobody sees the page, and does at the first look after that", () => {
    const s = start();
    page.visibilityState = "hidden";
    s.extra.prepare("wasm");
    expect([s.loads.length, note(), s.extra.current()]).toEqual([0, undefined, null]);
    // The browser closed it meanwhile: that says nothing about the check.
    expect(start().extra.current()).toBeNull();
    page.visibilityState = "visible";
    s.extra.prepare("wasm");
    expect([s.loads.length, note()]).toEqual([1, "busy"]);
  });

  it("keeps no note of a load that was on its way, also when that ends and the page looks on", async () => {
    const s = start();
    s.extra.prepare("wasm");
    page.visibilityState = "hidden";
    s.extra.close();
    s.extra.prepare("wasm");
    await s.loads[0]!.ok();
    expect([s.extra.ready, s.released.length, note()]).toEqual([false, 1, undefined]);
    s.extra.prepare("wasm");
    expect([s.loads.length, note()]).toEqual([1, undefined]);
    page.visibilityState = "visible";
    s.extra.prepare("wasm");
    expect([s.loads.length, note()]).toEqual([2, "busy"]);
  });
});

describe("a page that the browser closed during it", () => {
  it("doesn't load it at the next start, until somebody tries again", () => {
    start().extra.prepare("wasm");
    expect(note()).toBe("busy");
    // And at the one after that.
    for (let i = 0; i < 2; i++) {
      const next = start();
      next.extra.prepare("wasm");
      expect([next.extra.current(), next.loads.length]).toEqual(["off", 0]);
    }
    const later = start();
    later.extra.tryAgain();
    expect([later.extra.current(), start().extra.current()]).toEqual([null, null]);
    later.extra.prepare("wasm");
    expect(later.loads).toHaveLength(1);
    // It happens again.
    expect(start().extra.current()).toBe("off");
  });

  it("tries it once more in another build of ONNX Runtime, and remembers each build where it happened", () => {
    start().extra.prepare("wasm");
    expect(start().extra.current()).toBe("off");
    build = "jspi";
    const other = start();
    expect(other.extra.current()).toBeNull();
    other.extra.prepare("wasm");
    expect(other.loads).toHaveLength(1);
    // It happens there too. Now neither of them tries it again, however often the build changes.
    for (const now of ["jspi", "asyncify", "jspi"] as const) {
      build = now;
      expect(start().extra.current()).toBe("off");
    }
    const asked = start();
    asked.extra.tryAgain();
    expect(asked.extra.current()).toBeNull();
    build = "asyncify";
    expect(start().extra.current()).toBe("off");
  });

  it("goes by the build that the page really uses once it is chosen, and forgets only that one when it goes well", async () => {
    start().extra.prepare("wasm");
    // The page opens with the one build, and hears only then that it needs the other one.
    const s = start();
    expect(s.extra.current()).toBe("off");
    build = "plain";
    s.extra.prepare("wasm");
    expect([s.extra.current(), s.loads.length]).toEqual([null, 1]);
    await s.loads[0]!.ok();
    s.extra.close();
    expect(note()).toBe("busy");
  });

  it("also when that was while it looked, and not when it had been closed or had failed", async () => {
    await ready();
    expect(start().extra.current()).toBe("off");
    kept.clear();
    // The page can be gone right after this.
    (await ready()).extra.close();
    expect([note(), start().extra.current()]).toEqual([undefined, null]);
    const s = start();
    s.extra.prepare("wasm");
    await s.loads[0]!.no();
    expect(start().extra.current()).toBeNull();
  });

  it("doesn't use it in a browser that can't keep the note: that could go on for ever", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    for (const storage of [
      { getItem: blocked, setItem: blocked, removeItem: blocked },
      { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    ]) {
      vi.stubGlobal("localStorage", storage);
      const s = start();
      s.extra.prepare("wasm");
      expect([s.extra.current(), s.loads.length]).toEqual(["gave-up", 0]);
    }
  });
});

it("starts again when ONNX Runtime was loaded anew, and doesn't wait for what still runs in the old one", async () => {
  const s = await ready();
  const look = s.extra.run(input);
  s.extra.close();
  await expect(look).rejects.toThrow("closed");
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(1);
  s.extra.runtimeIsAnew();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(2);
  await s.loads[1]!.ok();
  // The old one ends after all, while the new one is being closed: that one still has to give its memory back.
  s.slowly();
  s.extra.close();
  await settle();
  await s.looks[0]!.ok();
  const [anew, old] = s.released;
  old!();
  await settle();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(2);
  anew!();
  await settle();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(3);
});

it("isn't tried by itself in the new one when it had failed in the old one: it can be what broke it", async () => {
  const s = await ready();
  const look = expect(s.extra.run(input)).rejects.toThrow("closed");
  await s.looks[0]!.no();
  await look;
  expect(s.extra.current()).toBe("failed");
  s.extra.runtimeIsAnew();
  expect(s.extra.current()).toBe("gave-up");
  await after(60_000);
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(1);
  // Somebody can still ask for it.
  s.extra.tryAgain();
  s.extra.prepare("wasm");
  expect(s.loads).toHaveLength(2);
});
