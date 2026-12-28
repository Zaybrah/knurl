/**
 * A stand-in for the Knurl detection model, for end-to-end tests of the camera wiring: a valid ONNX file
 * of a few hundred bytes with the real model's input and outputs, that ignores the image and always
 * reports the same four calibration points and one dart tip. Encoded by hand (protobuf), so the tests
 * need no Python or model download.
 *
 * The calibration points are where a board in the middle of the 160x160 output grid has them, seen from the
 * front. Opposite ones lie on lines through the bull, so the tip in the middle maps to the bull (DB) whatever the
 * camera shows.
 *
 * `confidence`: how sure it is of the tip. `dart: false` leaves out the tip, and with "drawn" it is only there when the middle of the picture is light (see drawn-dart.ts). `turned` finds the board that many degrees too far clockwise, and `radius` as large as that part of what it looks at. `oval`: how wide the board looks for its height, as from the side. With `blinded` it finds nothing in a picture that is mostly light,
 * such as a white wall. With `blinded: "bull"` it only finds a board with a blue or white bull in the middle of what it
 * looks at, so a board has a place in the picture. With `small` it finds one of `SMALL` times that size when the corner of
 * what it looks at is blue, so the scene can have a board that is far away (only with a drawn dart).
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

/** How large the double ring is then, as a part of the usual one. */
export const SMALL = 0.425;

export function fakeModel({
  dart = true,
  blinded = false,
  turned = 0,
  confidence = 0.9,
  // The detector fits its next look around a board of this size, so it stays where it is.
  radius = 0.377,
  oval = 1,
  small = false,
}: {
  dart?: boolean | "drawn";
  blinded?: boolean | "bull";
  turned?: number;
  confidence?: number;
  radius?: number;
  oval?: number;
  small?: boolean;
} = {}): Uint8Array {
  const g = 160;
  const c = 80;
  // Calibration top, bottom, left and right, then the dart tip.
  const r = radius * g;
  const board = (r: number) =>
    [-9, 171, 261, 81].map((deg) => {
      const a = ((deg + turned) * Math.PI) / 180;
      return { x: c + oval * r * Math.sin(a), y: c - r * Math.cos(a) };
    });
  const points = board(r);
  if (dart) points.push({ x: c, y: c });
  if (small) points.push(...board(SMALL * r));
  // [batch, channel, y, x], and where in that cell the point is.
  const peaks = points.map((p, i) => [0, i % 5, Math.floor(p.y), Math.floor(p.x)]);
  const inCell = points.flatMap(({ x, y }) => {
    const [row, column] = [Math.floor(y), Math.floor(x)];
    return [
      { at: [0, 0, row, column], value: x - column },
      { at: [0, 1, row, column], value: y - row },
    ];
  });
  const zero = tensor("", [1], FLOAT, floats([0]));
  const graph = cat(
    bytes(1, node("ConstantOfShape", ["peaks_shape"], ["p0"], [tensorAttr("value", zero)])),
    bytes(
      1,
      node("ScatterND", ["p0", "peak_at", small ? "peak_all" : dart === "drawn" ? "peak_seen" : "peak_value"], ["p1"]),
    ),
    // How far the green in the middle is above a half, times a lot, and between 0 and 1. For the tip only, the last peak.
    ...(dart === "drawn"
      ? [
          bytes(1, node("Slice", ["image", "mid_from", "mid_to"], ["mid"])),
          bytes(1, node("ReduceMean", ["mid"], ["mid_mean"])),
          bytes(1, node("Sub", ["mid_mean", "mid_half"], ["above"])),
          bytes(1, node("Mul", ["above", "mid_many"], ["above_much"])),
          bytes(1, node("Min", ["above_much", "mid_one"], ["above_most"])),
          bytes(1, node("Max", ["above_most", "zero"], ["is_light"])),
          bytes(1, node("Reshape", ["is_light", "mid_flat"], ["is_light_1"])),
          bytes(1, node("Mul", ["is_light_1", "peak_tip"], ["tip_seen"])),
          bytes(1, node("Add", ["tip_seen", "peak_board"], ["peak_seen"])),
          bytes(5, tensor("mid_from", [4], INT64, int64s([0, 1, 316, 316]))),
          bytes(5, tensor("mid_to", [4], INT64, int64s([1, 2, 324, 324]))),
          bytes(5, tensor("mid_half", [], FLOAT, floats([0.5]))),
          bytes(5, tensor("mid_many", [], FLOAT, floats([1000]))),
          bytes(5, tensor("mid_one", [], FLOAT, floats([1]))),
          bytes(5, tensor("mid_flat", [1], INT64, int64s([1]))),
          bytes(5, tensor("peak_tip", [peaks.length], FLOAT, floats(peaks.map((_, i) => (i === 4 ? confidence : 0))))),
          bytes(5, tensor("peak_board", [peaks.length], FLOAT, floats(peaks.map((_, i) => (i < 4 ? 0.9 : 0))))),
        ]
      : []),
    // The same for the blue in the corner: then the other four points take the place of the usual ones.
    ...(small
      ? [
          bytes(1, node("Slice", ["image", "corner_from", "corner_to"], ["corner"])),
          bytes(1, node("ReduceMean", ["corner"], ["corner_mean"])),
          bytes(1, node("Sub", ["corner_mean", "mid_half"], ["corner_above"])),
          bytes(1, node("Mul", ["corner_above", "mid_many"], ["corner_much"])),
          bytes(1, node("Min", ["corner_much", "mid_one"], ["corner_most"])),
          bytes(1, node("Max", ["corner_most", "zero"], ["is_blue"])),
          bytes(1, node("Reshape", ["is_blue", "mid_flat"], ["is_blue_1"])),
          bytes(1, node("Mul", ["is_blue_1", "peak_other"], ["other_seen"])),
          bytes(1, node("Add", ["other_seen", "peak_seen"], ["peak_all"])),
          bytes(5, tensor("corner_from", [4], INT64, int64s([0, 2, 0, 0]))),
          bytes(5, tensor("corner_to", [4], INT64, int64s([1, 3, 8, 8]))),
          bytes(
            5,
            tensor("peak_other", [peaks.length], FLOAT, floats(peaks.map((_, i) => (i < 4 ? -0.9 : i > 4 ? 0.9 : 0)))),
          ),
        ]
      : []),
    // Uses the image (times zero), so the graph has no unused input.
    bytes(1, node("ReduceMean", ["image"], ["mean"])),
    bytes(1, node("Mul", ["mean", "zero"], ["nothing"])),
    // How far the mean of the picture is below a half, times a lot, and between 0 and 1.
    ...(blinded
      ? [
          ...(blinded === "bull"
            ? [
                bytes(1, node("Slice", ["image", "bull_from", "bull_to"], ["bull"])),
                bytes(1, node("ReduceMean", ["bull"], ["bull_mean"])),
                bytes(1, node("Sub", ["bull_mean", "half"], ["below"])),
                bytes(5, tensor("bull_from", [4], INT64, int64s([0, 2, 316, 316]))),
                bytes(5, tensor("bull_to", [4], INT64, int64s([1, 3, 324, 324]))),
              ]
            : [bytes(1, node("Sub", ["half", "mean"], ["below"]))]),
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
    bytes(1, node("ScatterND", ["o0", "offset_at", "offset_value"], ["o1"])),
    bytes(1, node("Add", ["o1", "nothing"], ["offsets"])),
    str(2, "knurl-e2e-fake"),
    bytes(5, tensor("peaks_shape", [4], INT64, int64s([1, 5, g, g]))),
    bytes(5, tensor("offsets_shape", [4], INT64, int64s([1, 2, g, g]))),
    bytes(5, tensor("peak_at", [peaks.length, 4], INT64, int64s(peaks.flat()))),
    bytes(5, tensor("peak_value", [peaks.length], FLOAT, floats(peaks.map(() => 0.9)))),
    bytes(5, tensor("offset_at", [inCell.length, 4], INT64, int64s(inCell.flatMap((o) => o.at)))),
    bytes(5, tensor("offset_value", [inCell.length], FLOAT, floats(inCell.map((o) => o.value)))),
    bytes(5, tensor("zero", [], FLOAT, floats([0]))),
    bytes(11, valueInfo("image", [1, 3, 640, 640])),
    bytes(12, valueInfo("peaks", [1, 5, g, g])),
    bytes(12, valueInfo("offsets", [1, 2, g, g])),
  );
  return cat(int(1, 8), str(2, "knurl-e2e"), bytes(7, graph), bytes(8, int(2, 17)));
}

const intsAttr = (name: string, v: number[]) => cat(str(1, name), ...v.map((n) => int(8, n)), int(20, 7));

/** The colours of the marks that the model below looks for, and where they are: top, bottom, left and right. */
export const MARKS = [
  ["#f00", -9],
  ["#0f0", 171],
  ["#f0f", 261],
  ["#ff0", 81],
] as const;

/**
 * A stand-in for the model that checks which number is the 20. It finds the four points of the board by their colour, so
 * it sees how far a board is really turned. Like the real one it gets lost when the picture is upside down: it only knows
 * the mark of the 20 in the upper half. `knowsAll`: it knows that one everywhere, but less well below. Then it is never sure
 * whether the picture is upside down, as on some real boards.
 */
export function fakeCheckModel({ knowsAll = false } = {}): Uint8Array {
  const g = 160;
  // How much of its own colour there is, more than of the others. The last channel is for darts, which it doesn't know.
  const weights = [2, -2, -2, -2, 2, -2, 2, -4, 2, 2, 2, -4, 0, 0, 0];
  const least = [-1, -1, -3, -3, -1];
  const known = Array.from({ length: 5 * g }, (_, i) => (i < g && i >= g / 2 ? (knowsAll ? 0.6 : 0.1) : 1));
  const zero = tensor("", [1], FLOAT, floats([0]));
  const graph = cat(
    bytes(1, node("Conv", ["image", "weights", "least"], ["colour"])),
    bytes(1, node("Max", ["colour", "zero"], ["some"])),
    bytes(1, node("Min", ["some", "one"], ["marks"])),
    bytes(
      1,
      node("AveragePool", ["marks"], ["cells"], [intsAttr("kernel_shape", [4, 4]), intsAttr("strides", [4, 4])]),
    ),
    bytes(1, node("Mul", ["cells", "known"], ["peaks"])),
    bytes(1, node("ConstantOfShape", ["offsets_shape"], ["o0"], [tensorAttr("value", zero)])),
    bytes(1, node("Add", ["o0", "half"], ["offsets"])),
    str(2, "knurl-e2e-fake-check"),
    bytes(5, tensor("weights", [5, 3, 1, 1], FLOAT, floats(weights))),
    bytes(5, tensor("least", [5], FLOAT, floats(least))),
    bytes(5, tensor("known", [1, 5, g, 1], FLOAT, floats(known))),
    bytes(5, tensor("zero", [], FLOAT, floats([0]))),
    bytes(5, tensor("one", [], FLOAT, floats([1]))),
    bytes(5, tensor("half", [], FLOAT, floats([0.5]))),
    bytes(5, tensor("offsets_shape", [4], INT64, int64s([1, 2, g, g]))),
    bytes(11, valueInfo("image", [1, 3, 640, 640])),
    bytes(12, valueInfo("peaks", [1, 5, g, g])),
    bytes(12, valueInfo("offsets", [1, 2, g, g])),
  );
  return cat(int(1, 8), str(2, "knurl-e2e"), bytes(7, graph), bytes(8, int(2, 17)));
}
