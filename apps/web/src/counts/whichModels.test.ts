import { expect, it } from "vitest";
import { mayLook } from "./whichModels";

it("only the phone's own model may look on a computer, and the ones that are allowed there", () => {
  const [small, large, other] = ["small.onnx", "large.onnx", "other.onnx"];
  expect(mayLook(small, small)).toBe(true);
  expect(mayLook(large, small)).toBe(false);
  expect(mayLook(large, small, [large])).toBe(true);
  expect(mayLook(other, small, [large])).toBe(false);
  // Only the computer's model is in that list: a phone with the large one gets no smaller one.
  expect(mayLook(small, large, [large])).toBe(false);
});
