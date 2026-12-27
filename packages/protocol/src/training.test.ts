import { expect, it } from "vitest";
import { packPicture, TrainingPictureSchema, unpackPicture } from "./training";

const point = { x: 540.5, y: 120, confidence: 0.98 };
const info = {
  room: "K7QP2M",
  game: "g_0123456789ab",
  turn: 4,
  dart: 2,
  why: "dart",
  age: 120,
  board: [point, point, point, point],
  tips: [{ x: 500, y: 300, segment: "T20", confidence: 0.91 }],
  deletes: 0,
  moved: false,
  model: "knurl-darts-0.1.0.onnx",
  app: "d374dbc",
} as const;
type Info = Parameters<typeof packPicture>[0];
const jpeg = Uint8Array.from([0xff, 0xd8, 1, 2, 3]);

it("packs a picture with what belongs to it, and takes it apart again", () => {
  const packed = packPicture(info as unknown as Info, jpeg);
  expect(unpackPicture(packed)).toEqual({ info, jpeg });
  // Also as a part of a larger buffer, as Node hands them out.
  const larger = new Uint8Array(packed.length + 20);
  larger.set(packed, 7);
  expect(unpackPicture(larger.subarray(7, 7 + packed.length))).toEqual({ info, jpeg });
});

it("refuses a request that is cut off or isn't one", () => {
  const packed = packPicture(info as unknown as Info, new Uint8Array());
  for (const end of [0, 3, 4, 40, packed.length - 1]) expect(unpackPicture(packed.subarray(0, end))).toBeNull();
  expect(unpackPicture(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 1]))).toBeNull();
  // Spaces don't change what it says, but reading a very large one holds up the server.
  const spaces = (n: number) => {
    const json = Uint8Array.from(JSON.stringify(info).padEnd(n), (c) => c.charCodeAt(0));
    const out = new Uint8Array(4 + n);
    new DataView(out.buffer).setUint32(0, n);
    out.set(json, 4);
    return out;
  };
  expect(unpackPicture(spaces(60_000))?.info).toEqual(info);
  expect(unpackPicture(spaces(70_000))).toBeNull();
});

it("takes nothing that isn't listed, and no text that could hold a name", () => {
  const ok = (more: object) => TrainingPictureSchema.safeParse({ ...info, ...more }).success;
  expect(ok({})).toBe(true);
  expect(ok({ board: null, tips: [] })).toBe(true);
  for (const wrong of [
    { player: "Ann" },
    { why: "Ann" },
    { game: "Ann & Bob" },
    { tips: [{ ...info.tips[0], player: "Ann" }] },
    { tips: [{ ...info.tips[0], segment: "Ann" }] },
    { board: [point] },
    { turn: -1 },
    { age: -5 },
  ])
    expect(ok(wrong), JSON.stringify(wrong)).toBe(false);
  // Not refused: that would cost a picture.
  for (const private_ of ["Ann", "Ann's phone", "192.168.1.10", "home.example.nl", "ROOM22"])
    expect(TrainingPictureSchema.parse({ ...info, model: private_, app: private_ })).toMatchObject({
      ...{ model: "other", app: "other" },
    });
});
