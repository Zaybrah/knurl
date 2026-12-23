/**
 * A stand-in for the Knurl detection model, for end-to-end tests of the camera wiring: a valid ONNX file
 * of a few hundred bytes with the real model's input and outputs, that ignores the image and always
 * reports the same four calibration points and one dart tip. Encoded by hand (protobuf), so the tests
 * need no Python or model download.
 *
 * The calibration points sit symmetrically around the tip: top, bottom, left and right of it in the
 * 160x160 output grid. Opposite calibration points lie on lines through the bull, so the tip maps to the
 * bull (DB) whatever the camera shows.
 *
 * `dart: false` leaves out the tip. With `blinded` it finds nothing in a picture that is mostly light,
 * such as a white wall.
 */

const enc = new TextEncoder();

function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}
const cat = (...parts: (number[] | Uint8Array)[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const int = (field: number, n: number) => cat(varint(field << 3), varint(n));
const bytes = (field: number, b: Uint8Array) => cat(varint((field << 3) | 2), varint(b.length), b);
const str = (field: number, s: string) => bytes(field, enc.encode(s));

const FLOAT = 1;
const INT64 = 7;
const floats = (v: number[]) => new Uint8Array(Float32Array.from(v).buffer);
const int64s = (v: number[]) => new Uint8Array(BigInt64Array.from(v.map(BigInt)).buffer);

const tensor = (name: string, dims: number[], type: number, raw: Uint8Array) =>
  cat(...dims.map((d) => int(1, d)), int(2, type), str(8, name), bytes(9, raw));

const node = (op: string, inputs: string[], outputs: string[], attrs: Uint8Array[] = []) =>
  cat(...inputs.map((i) => str(1, i)), ...outputs.map((o) => str(2, o)), str(4, op), ...attrs.map((a) => bytes(5, a)));

const tensorAttr = (name: string, t: Uint8Array) => cat(str(1, name), int(20, 4), bytes(5, t));

const valueInfo = (name: string, dims: number[]) => {
  const shape = cat(...dims.map((d) => bytes(1, int(1, d))));
  return cat(str(1, name), bytes(2, bytes(1, cat(int(1, FLOAT), bytes(2, shape)))));
};

export function fakeModel({ dart = true, blinded = false } = {}): Uint8Array {
  const g = 160;
  const c = 80;
  // [batch, channel, y, x]: calibration top, bottom, left, right, then the dart tip.
  const peaks = [[0, 0, 20, c], [0, 1, 140, c], [0, 2, c, 20], [0, 3, c, 140], ...(dart ? [[0, 4, c, c]] : [])];
  const zero = tensor("", [1], FLOAT, floats([0]));
  const graph = cat(
    bytes(1, node("ConstantOfShape", ["peaks_shape"], ["p0"], [tensorAttr("value", zero)])),
    bytes(1, node("ScatterND", ["p0", "peak_at", "peak_value"], ["p1"])),
    // Uses the image (times zero), so the graph has no unused input.
    bytes(1, node("ReduceMean", ["image"], ["mean"])),
    bytes(1, node("Mul", ["mean", "zero"], ["nothing"])),
    // How far the mean of the picture is below a half, times a lot, and between 0 and 1.
    ...(blinded
      ? [
          bytes(1, node("Sub", ["half", "mean"], ["below"])),
          bytes(1, node("Mul", ["below", "many"], ["much"])),
          bytes(1, node("Min", ["much", "one"], ["most"])),
          bytes(1, node("Max", ["most", "zero"], ["sees"])),
          bytes(1, node("Mul", ["p1", "sees"], ["peaks"])),
          bytes(5, tensor("half", [], FLOAT, floats([0.5]))),
          bytes(5, tensor("many", [], FLOAT, floats([1000]))),
          bytes(5, tensor("one", [], FLOAT, floats([1]))),
        ]
      : [bytes(1, node("Add", ["p1", "nothing"], ["peaks"]))]),
    bytes(1, node("ConstantOfShape", ["offsets_shape"], ["o0"], [tensorAttr("value", zero)])),
    bytes(1, node("Add", ["o0", "nothing"], ["offsets"])),
    str(2, "knurl-e2e-fake"),
    bytes(5, tensor("peaks_shape", [4], INT64, int64s([1, 5, g, g]))),
    bytes(5, tensor("offsets_shape", [4], INT64, int64s([1, 2, g, g]))),
    bytes(5, tensor("peak_at", [peaks.length, 4], INT64, int64s(peaks.flat()))),
    bytes(5, tensor("peak_value", [peaks.length], FLOAT, floats(peaks.map(() => 0.9)))),
    bytes(5, tensor("zero", [], FLOAT, floats([0]))),
    bytes(11, valueInfo("image", [1, 3, 640, 640])),
    bytes(12, valueInfo("peaks", [1, 5, g, g])),
    bytes(12, valueInfo("offsets", [1, 2, g, g])),
  );
  return cat(int(1, 8), str(2, "knurl-e2e"), bytes(7, graph), bytes(8, int(2, 17)));
}
