import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "./index";

describe("@knurl/protocol", () => {
  it("is protocol version 0", () => {
    expect(PROTOCOL_VERSION).toBe(0);
  });
});
