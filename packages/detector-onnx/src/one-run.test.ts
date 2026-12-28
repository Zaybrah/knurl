import { describe, expect, it } from "vitest";
import { runOf } from "./detector";

/** Sessions of one ONNX Runtime. Each run ends when the test says so. */
function runtime() {
  const runs: { of: string; end: () => Promise<void>; fail: () => Promise<void> }[] = [];
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve));
  const tensor = { getData: () => Promise.resolve(new Float32Array(1)) };
  const session = (of: string) => ({
    run: () =>
      new Promise((resolve, reject) =>
        runs.push({
          of,
          end: () => (resolve({ peaks: tensor, offsets: tensor }), settle()),
          fail: () => (reject(new Error("memory access out of bounds")), settle()),
        }),
      ),
  });
  const ort = { Tensor: class {} } as never;
  return { runs, settle, run: (of: string) => runOf(ort, session(of) as never) };
}
const input = new Float32Array(1);

describe("runs of the models in one ONNX Runtime", () => {
  it("are one after another, of both models together, also when nobody waits for the one before", async () => {
    const { runs, settle, run } = runtime();
    const [first, second] = [run("first"), run("second")];
    // The page let go of this one: it stopped in the middle of the check.
    void second(input);
    const look = first(input);
    void second(input);
    await settle();
    expect(runs.map((r) => r.of)).toEqual(["second"]);
    await runs[0]!.end();
    expect(runs.map((r) => r.of)).toEqual(["second", "first"]);
    await runs[1]!.end();
    await expect(look).resolves.toHaveProperty("peaks");
    expect(runs.map((r) => r.of)).toEqual(["second", "first", "second"]);
  });

  it("stop after one that failed, of either model: the next one would freeze the page", async () => {
    const { runs, settle, run } = runtime();
    const [first, second] = [run("first"), run("second")];
    const failed = expect(second(input)).rejects.toThrow("memory access out of bounds");
    const waited = expect(first(input)).rejects.toThrow("ONNX Runtime broke before this");
    await settle();
    await runs[0]!.fail();
    await failed;
    await waited;
    for (const model of [first, second]) await expect(model(input)).rejects.toThrow("broke before this");
    expect(runs).toHaveLength(1);
  });

  it("have nothing to do with those in another ONNX Runtime", async () => {
    const [broken, anew] = [runtime(), runtime()];
    const failed = expect(broken.run("first")(input)).rejects.toThrow("memory");
    void anew.run("first")(input);
    await anew.settle();
    expect(anew.runs).toHaveLength(1);
    await broken.runs[0]!.fail();
    await failed;
    void anew.run("second")(input);
    await anew.runs[0]!.end();
    expect(anew.runs).toHaveLength(2);
  });
});
