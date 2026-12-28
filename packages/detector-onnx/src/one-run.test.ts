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

  it("go on after one that failed", async () => {
    const { runs, settle, run } = runtime();
    const failed = expect(run("first")(input)).rejects.toThrow("memory access out of bounds");
    const next = run("second")(input);
    await settle();
    await runs[0]!.fail();
    await failed;
    await runs[1]!.end();
    await expect(next).resolves.toHaveProperty("offsets");
  });

  it("don't wait for those in another ONNX Runtime", async () => {
    const [broken, anew] = [runtime(), runtime()];
    void broken.run("first")(input);
    void anew.run("first")(input);
    await anew.settle();
    expect(anew.runs).toHaveLength(1);
  });
});
