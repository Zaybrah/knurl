import type * as Ort from "onnxruntime-web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LookLost, wasmInWorker, type WorkerLike } from "./modelSession";
import type { Answer, Ask } from "./modelWorker";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tensor = (n: number) => ({ getData: () => Promise.resolve(new Float32Array([n])) });
const feeds = { image: { data: new Float32Array([1, 2, 3]), dims: [1, 3, 1, 1] } } as unknown as Record<
  string,
  Ort.Tensor
>;
const WASM = { executionProviders: ["wasm"] };

function setup({ make = true, start = true, broken = false } = {}) {
  const asks: Ask[] = [];
  const workers: (WorkerLike & { terminated: boolean })[] = [];
  const failed: string[] = [];
  /** What the page itself was asked for. */
  const page: string[] = [];
  const readModel = vi.fn(() => Promise.resolve(new Uint8Array([9])));
  const ort = {
    Tensor: class {},
    InferenceSession: {
      create: (model: Uint8Array, o: typeof WASM) => {
        page.push(`create ${o.executionProviders[0]} ${model[0]}`);
        if (broken) return Promise.reject(new Error("not a model"));
        return Promise.resolve({
          run: () => {
            page.push("run");
            return Promise.resolve({ peaks: tensor(1), offsets: tensor(2) });
          },
          release: () => Promise.resolve(),
        });
      },
    },
  } as unknown as typeof Ort;
  const makeWorker = () => {
    if (!make) throw new DOMException("no", "SecurityError");
    const w = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      terminated: false,
      postMessage: (ask: Ask) => {
        asks.push(ask);
        if (start && ask.type === "start") say({ type: "done", id: ask.id });
      },
      terminate: () => void (w.terminated = true),
    } as WorkerLike & { terminated: boolean };
    workers.push(w);
    return w;
  };
  const say = (data: Answer) => void Promise.resolve().then(() => workers.at(-1)!.onmessage?.({ data }));
  const model = wasmInWorker(ort, { makeWorker, readModel, ort: "/ort.mjs", wasm: "/ort/" }, (step, e) =>
    failed.push(`${step}: ${e instanceof Error ? e.message : String(e)}`),
  );
  const create = (o: object = WASM) => model.ort.InferenceSession.create(new Uint8Array([7]), o);
  const answer = (peaks: number) => {
    const { id } = asks.at(-1)!;
    say({ type: "done", id, out: { peaks: new Float32Array([peaks]), offsets: new Float32Array([0]) } });
  };
  const wait = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
  return { asks, workers, failed, page, readModel, model, create, say, answer, wait };
}
const peaksOf = async (out: Ort.InferenceSession.OnnxValueMapType) => [
  ...((await (out.peaks as Ort.Tensor).getData()) as Float32Array),
];

it("runs WASM in the worker, and leaves WebGPU in the page", async () => {
  const s = setup();
  await s.create({ executionProviders: ["webgpu"] });
  expect([s.page, s.workers.length, s.model.where()]).toEqual([["create webgpu 7"], 0, "wasm"]);
  const session = await s.create();
  expect(s.asks[0]).toMatchObject({ type: "start", ort: "/ort.mjs", wasm: "/ort/", model: new Uint8Array([7]) });
  expect(s.model.where()).toBe("wasm-worker");
  const out = session.run(feeds);
  expect(s.asks[1]).toMatchObject({ type: "run", input: feeds.image!.data, dims: [1, 3, 1, 1] });
  s.answer(5);
  expect(await peaksOf(await out)).toEqual([5]);
  // The numbers that the page fills again for the next look are still its own.
  expect((feeds.image!.data as Float32Array).length).toBe(3);
  expect([s.page.length, s.failed]).toEqual([1, []]);
});

it("keeps the answers apart when one look was given up and the next one has begun", async () => {
  const s = setup();
  const session = await s.create();
  const [first, second] = [session.run(feeds), session.run(feeds)];
  const [a, b] = s.asks.slice(1).map((ask) => ask.id);
  const out = (n: number) => ({ peaks: new Float32Array([n]), offsets: new Float32Array([0]) });
  s.say({ type: "done", id: b!, out: out(2) });
  s.say({ type: "done", id: a!, out: out(1) });
  expect([await peaksOf(await first), await peaksOf(await second)]).toEqual([[1], [2]]);
});

it.each<[string, Parameters<typeof setup>[0], (s: ReturnType<typeof setup>) => Promise<void> | void]>([
  ["the browser has no such worker", { make: false }, () => undefined],
  ["its file is gone", { start: false }, (s) => s.workers[0]!.onerror?.({ message: "" })],
  [
    "the model can't start in it",
    { start: false },
    (s) => s.say({ type: "failed", id: s.asks[0]!.id, error: "no memory" }),
  ],
  ["it never says a word", { start: false }, (s) => s.wait(20_000)],
])("starts in the page when %s, and says so once", async (_, options, happen) => {
  const s = setup(options);
  const creating = s.create();
  await s.wait(0);
  await happen(s);
  const session = await creating;
  expect(s.model.where()).toBe("wasm");
  expect(await peaksOf(await session.run(feeds))).toEqual([1]);
  await session.run(feeds);
  expect(s.page).toEqual(["create wasm 7", "run", "run"]);
  expect(s.failed).toEqual([expect.stringMatching(/^starting the model in a worker: ./)]);
  expect(s.workers.every((w) => w.terminated)).toBe(true);
});

it("says that the model is wrong, and not the worker, when the page can't start it either", async () => {
  const s = setup({ start: false, broken: true });
  const creating = expect(s.create()).rejects.toThrow("not a model");
  s.say({ type: "failed", id: s.asks[0]!.id, error: "not a model" });
  await creating;
  expect(s.failed).toEqual([]);
});

it("waits as long as it takes while the worker says that it is busy", async () => {
  const s = setup({ start: false });
  const creating = s.create();
  for (let i = 0; i < 300; i++) {
    await s.wait(1000);
    s.say({ type: "beat" });
  }
  s.say({ type: "done", id: s.asks[0]!.id });
  await creating;
  expect([s.model.where(), s.failed]).toEqual(["wasm-worker", []]);
});

it.each<[string, (s: ReturnType<typeof setup>) => Promise<void> | void]>([
  ["stops", (s) => s.workers[0]!.onerror?.({ message: "out of memory" })],
  ["is gone without a word", (s) => s.wait(8000)],
  ["can't do it", (s) => s.say({ type: "failed", id: s.asks.at(-1)!.id, error: "bad" })],
])("goes on in the page with a new picture when the worker %s", async (_, happen) => {
  const s = setup();
  const session = await s.create();
  const first = session.run(feeds);
  s.answer(1);
  await first;
  const look = expect(session.run(feeds)).rejects.toThrow(LookLost);
  await happen(s);
  await look;
  // The page is ready by then, so the next look doesn't wait for it.
  expect(s.page).toEqual(["create wasm 9"]);
  await session.run(feeds);
  await session.run(feeds);
  // From the browser's own storage: the first copy isn't kept in memory.
  expect(s.page).toEqual(["create wasm 9", "run", "run"]);
  expect(s.readModel).toHaveBeenCalledTimes(1);
  expect([s.failed.length, s.model.where(), s.workers[0]!.terminated]).toEqual([1, "wasm", true]);
});

it("gives the first look more time, because the browser still has to prepare the model then", async () => {
  const s = setup();
  const session = await s.create();
  const first = session.run(feeds);
  await s.wait(7500);
  // The clock of the picture hasn't run out, and 8 seconds without a word are still fine.
  s.answer(4);
  expect(await peaksOf(await first)).toEqual([4]);
  const again = setup();
  const slow = expect((await again.create()).run(feeds)).rejects.toThrow(LookLost);
  await again.wait(19_000);
  expect(again.model.where()).toBe("wasm-worker");
  await again.wait(1000);
  await slow;
  expect(again.model.where()).toBe("wasm");
});

it("drops an answer about a picture from before the phone was locked, and goes on with the worker", async () => {
  const s = setup();
  const session = await s.create();
  const look = expect(session.run(feeds)).rejects.toThrow(LookLost);
  // Everything stood still, also the timers.
  vi.setSystemTime(Date.now() + 60_000);
  s.answer(5);
  await look;
  const next = session.run(feeds);
  await s.wait(3000);
  s.answer(6);
  expect(await peaksOf(await next)).toEqual([6]);
  expect([s.model.where(), s.failed]).toEqual(["wasm-worker", []]);
});

it("tries the page again at the next look when it couldn't get the model", async () => {
  const s = setup();
  const session = await s.create();
  s.readModel.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const look = session.run(feeds);
  s.workers[0]!.onerror?.({ message: "" });
  await expect(look).rejects.toThrow("Failed to fetch");
  expect(await peaksOf(await session.run(feeds))).toEqual([1]);
});

it("isn't silent while nothing is asked, and lets the worker go at the end", async () => {
  const s = setup();
  const session = await s.create();
  await s.wait(600_000);
  expect([s.model.where(), s.failed]).toEqual(["wasm-worker", []]);
  const look = session.run(feeds);
  s.model.dispose();
  await expect(look).rejects.toThrow();
  expect([s.workers[0]!.terminated, s.page, s.failed]).toEqual([true, [], []]);
  expect(vi.getTimerCount()).toBe(0);
});
