import { expect, it } from "vitest";
import { detail, inWords, photoInWords, type Piece } from "./cameraTest";

const SIDE = 96;
/** Small print: blocks of a few pixels, always the same. `blur`: how soft it is. `noise`: another one each time. */
function print({ blur = 0, noise = 0, moved = 0, seed = 1 } = {}): Piece {
  let n = seed;
  const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  const block = (x: number, y: number) =>
    (((x + moved) >> 2) * 7 + (y >> 2) * 13 + ((x + moved) >> 3) * (y >> 3)) % 5 < 2 ? 40 : 200;
  const grey = new Float32Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) {
      let sum = 0;
      for (let dy = -blur; dy <= blur; dy++)
        for (let dx = -blur; dx <= blur; dx++) sum += block(x + dx + 8, y + dy + 8);
      grey[y * SIDE + x] = sum / (2 * blur + 1) ** 2 + noise * (random() - 0.5);
    }
  return { side: SIDE, grey };
}

it("sees more detail in a sharp picture than in a soft one, whatever noise the camera adds", () => {
  const soft = detail(print({ blur: 2, noise: 6, seed: 3 }), print({ blur: 2, noise: 6, seed: 9 }))!;
  const sharp = detail(print({ noise: 30, seed: 5 }), print({ noise: 30, seed: 11 }))!;
  expect(sharp / soft).toBeGreaterThan(2);
  // Noise alone isn't detail.
  const same = detail(print({ blur: 2, noise: 16, seed: 21 }), print({ blur: 2, noise: 16, seed: 23 }))!;
  expect(same / soft).toBeGreaterThan(0.8);
  expect(same / soft).toBeLessThan(1.25);
});

it("says nothing when the phone moved between the two", () => {
  expect(detail(print(), print({ moved: 7 }))).toBeNull();
});

it("says in plain words what the phone gives, and from how far that is enough", () => {
  const usual = { width: 1080, height: 1920 };
  const large = { width: 2160, height: 3840 };
  expect(inWords({ usual, large, sharper: 1.84 })).toEqual([
    "This phone gives a page 4K, and it's sharper.",
    "Usual picture: 1080 x 1920. Largest: 2160 x 3840.",
    "It shows 1.8 times as much fine detail.",
    "In a board session, the phone can stand at most about 1.8 metres from the board.",
  ]);
  const only = inWords({ usual, large, sharper: 1.1 });
  expect([only[0], only.at(-1)]).toEqual([
    "This phone gives a page 4K, but it isn't sharper.",
    "In a board session, the phone can stand at most about 90 cm from the board.",
  ]);
  expect(inWords({ usual, large, sharper: null })[0]).toContain("couldn't be measured");
  expect(inWords({ usual, large: usual, sharper: null })[0]).toBe(
    "This phone doesn't give a page more than 1080 x 1920.",
  );
  expect(inWords({ usual, large: null, sharper: null })[1]).toBe(
    "Usual picture: 1080 x 1920. Largest: the phone refused.",
  );
  expect(photoInWords({ width: 3024, height: 4032 })).toBe(
    "A photo with the phone's own camera is 3024 x 4032. For the photos of the empty board you can stand up to about 1.5 metres from it.",
  );
});
