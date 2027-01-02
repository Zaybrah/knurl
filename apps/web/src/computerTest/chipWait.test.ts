import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChipNow, ChipWait, waitInShort, waitInWords, type Chip, type HasChip, type Ticker } from "./chipWait";

beforeEach(
  () =>
    void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] }),
);
afterEach(() => void vi.useRealTimers());

/** `busy`: for so long it takes 60 ms more. `looksEvery`: so often the browser looks whether the chip is done. `atOrders`: and also when it gets an order. */
function browser({ looksEvery = 0, atOrders = true, never = false, works = 2, busy = 0 } = {}) {
  const isBusy = performance.now() + busy;
  let waiting: { from: number; done: () => void }[] = [];
  let orders = 0;
  const look = () => {
    const ready = waiting.filter((w) => performance.now() >= w.from);
    waiting = waiting.filter((w) => !ready.includes(w));
    for (const w of ready) w.done();
  };
  if (!never) setInterval(look, looksEvery || 1);
  const chip: Chip = {
    queue: {
      submit: () => {
        orders++;
        if (atOrders) look();
      },
      onSubmittedWorkDone: () =>
        new Promise<void>((done) =>
          waiting.push({ from: performance.now() + works + (performance.now() < isBusy ? 60 : 0), done }),
        ),
    },
  };
  return { chip, orders: () => orders, waits: chip.queue.onSubmittedWorkDone };
}
const made: { isOn: boolean; isClosed: boolean }[] = [];
const ticker = (tick: () => void): Ticker => {
  const state = { isOn: false, isClosed: false };
  made.push(state);
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    on: (isOn) => {
      state.isOn = isOn;
      clearInterval(timer);
      if (isOn) timer = setInterval(tick, 4);
    },
    close: () => {
      state.isClosed = true;
      clearInterval(timer);
    },
  };
};
async function start(b: ReturnType<typeof browser>) {
  made.length = 0;
  const begins = ChipWait.of(b.chip, ticker);
  await vi.advanceTimersByTimeAsync(20_000);
  return begins;
}
/** How long this takes, for something that waits for the chip twice, as a run of the model does. */
async function timeOf(b: ReturnType<typeof browser>, wait: Pick<ChipWait, "during">): Promise<number> {
  const from = performance.now();
  let at = 0;
  void wait.during(async () => {
    await b.waits();
    await b.waits();
    at = performance.now();
  });
  await vi.advanceTimersByTimeAsync(1000);
  return at - from;
}

describe("the model of a game", () => {
  const late = () => {
    const b = browser({ looksEvery: 100 });
    return { ...b, ort: { env: { webgpu: { device: Promise.resolve(b.chip) } } } };
  };
  const now = async (ort: HasChip, backend = "webgpu", chip = new ChipNow((c) => ChipWait.of(c, ticker))) => {
    const wait = chip.runsIn(ort, backend);
    await vi.advanceTimersByTimeAsync(20_000);
    return { chip, wait: await wait };
  };

  it("has the way around it while it looks", async () => {
    made.length = 0;
    const b = late();
    const { chip, wait } = await now(b.ort);
    expect(wait).toMatchObject({ is: "helped", ms: 100 });
    expect(chip.is).toBe("helped");
    expect(await timeOf(b, chip)).toBeLessThan(20);
    expect(made).toEqual([{ isOn: false, isClosed: false }]);
  });

  it("has it in the ONNX Runtime that it goes on in, and the one before gets nothing more", async () => {
    made.length = 0;
    const [before, after] = [late(), late()];
    const { chip } = await now(before.ort);
    // This look never ends: that's why it goes on in another one.
    void chip.during(() => new Promise(() => undefined));
    await now(after.ort, "webgpu", chip);
    expect(made.map((m) => m.isClosed)).toEqual([true, false]);
    const orders = before.orders();
    expect(await timeOf(after, chip)).toBeLessThan(20);
    expect(before.orders()).toBe(orders);
    const broken = { env: { webgpu: { device: Promise.reject(new Error("lost")) } } };
    expect((await now(broken, "webgpu", chip)).wait).toBeNull();
    await now(after.ort, "webgpu", chip);
    // And then on the processor.
    await now(after.ort, "wasm", chip);
    expect(made.map((m) => m.isClosed)).toEqual([true, true, true]);
  });

  it("runs as it did before on the processor, without a chip, or when this fails", async () => {
    made.length = 0;
    const b = late();
    const broken = { env: { webgpu: { device: Promise.reject(new Error("lost")) } } };
    const all = [now(b.ort, "wasm"), now({ env: {} }), now({ env: { webgpu: {} } }), now(broken)];
    for (const { chip, wait } of await Promise.all(all)) {
      expect(wait).toBeNull();
      expect(chip.is).toBeUndefined();
      expect(await chip.during(() => Promise.resolve(3))).toBe(3);
    }
    expect(b.orders()).toBe(0);
    expect(made).toEqual([]);
  });
});

describe("a browser that hears late that the chip is done", () => {
  it("is noticed by measuring, and hears it at once while the model runs", async () => {
    const b = browser({ looksEvery: 100 });
    const wait = (await start(b))!;
    expect(wait.wait).toMatchObject({ is: "helped", ms: 100 });
    expect(wait.wait.is === "helped" && wait.wait.then).toBeLessThan(10);
    expect(await timeOf(b, wait)).toBeLessThan(20);
    // Only while the model runs.
    const before = b.orders();
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.orders()).toBe(before);
    expect(made).toEqual([{ isOn: false, isClosed: false }]);
    wait.close();
    expect(made[0]!.isClosed).toBe(true);
  });

  it("is noticed too when it happens to look just after the first order", async () => {
    const b = browser({ looksEvery: 100 });
    await vi.advanceTimersByTimeAsync(80);
    expect((await start(b))!.wait).toMatchObject({ is: "helped", ms: 100 });
  });

  it("gets its orders until the last of two runs is done, also when one fails", async () => {
    const wait = (await start(browser({ looksEvery: 100 })))!;
    let end!: () => void;
    const first = wait.during(() => new Promise<void>((done) => (end = done)));
    await expect(wait.during(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
    expect(made[0]!.isOn).toBe(true);
    end();
    await first;
    expect(made[0]!.isOn).toBe(false);
  });

  it("gets no more orders when the chip never answers, until the next run", async () => {
    const b = browser({ looksEvery: 100 });
    const wait = (await start(b))!;
    const never = () => new Promise<void>(() => undefined);
    void wait.during(never);
    await vi.advanceTimersByTimeAsync(4000);
    void wait.during(never);
    await vi.advanceTimersByTimeAsync(4900);
    expect(made[0]!.isOn).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(made[0]!.isOn).toBe(false);
    const before = b.orders();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(b.orders()).toBe(before);
    expect(await timeOf(b, wait)).toBeLessThan(20);
  });

  it("isn't taken for one on a phone that is still busy with the start", async () => {
    const b = browser({ busy: 190 });
    expect((await start(b))!.wait.is).toBe("ok");
    expect(made).toEqual([]);
  });

  it("is measured for at most a second, also when the chip never answers", async () => {
    for (const how of [{ never: true }, { busy: 60_000, looksEvery: 400 }]) {
      const begins = ChipWait.of(browser(how).chip, ticker);
      let isDone = false;
      void begins.then(() => (isDone = true));
      await vi.advanceTimersByTimeAsync(1010);
      expect(isDone).toBe(true);
      expect(await begins).toBeNull();
    }
  });

  it("is left alone when the orders don't help", async () => {
    const b = browser({ looksEvery: 100, atOrders: false });
    const wait = (await start(b))!;
    expect(wait.wait).toMatchObject({ is: "late", ms: 100 });
    expect(made).toEqual([{ isOn: false, isClosed: true }]);
    const before = b.orders();
    expect(await timeOf(b, wait)).toBeGreaterThan(100);
    expect(b.orders()).toBe(before);
  });
});

describe("a browser that hears it at once", () => {
  it.each([0, 15])("gets nothing extra, when it looks every %i ms", async (looksEvery) => {
    const b = browser({ looksEvery });
    const wait = (await start(b))!;
    expect(wait.wait.is).toBe("ok");
    expect(made).toEqual([]);
    const before = b.orders();
    await timeOf(b, wait);
    expect(b.orders()).toBe(before);
  });
});

it("goes on without it when the chip gives no answer", async () => {
  expect(await start(browser({ never: true, atOrders: false }))).toBeNull();
  expect(made).toEqual([]);
});

it("says whether it was used", () => {
  expect(waitInShort({ is: "helped", ms: 100.2, then: 0.3 })).toBe("100 ms, with the way around it 1 ms: used");
  expect(waitInShort({ is: "ok", ms: 2.4 })).toBe("2 ms, the way around it: not needed");
  expect(waitInShort({ is: "late", ms: 100 })).toBe("100 ms, the way around it: doesn't help, not used");
  expect(waitInWords({ is: "helped", ms: 100, then: 4 })).toContain("This page gets round that: 4 ms.");
});
