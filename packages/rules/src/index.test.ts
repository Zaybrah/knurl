import { describe, expect, it } from "vitest";
import { RULES_VERSION } from "./index";

describe("@knurl/rules", () => {
  it("exports a version", () => {
    expect(RULES_VERSION).toBe(0);
  });
});
