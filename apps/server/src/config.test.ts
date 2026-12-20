import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("uses defaults, and treats empty values as unset", () => {
    const c = loadConfig({ PORT: "", HOST: " ", DATABASE_PATH: "", TRUST_PROXY: "" });
    expect(c).toMatchObject({
      port: 8080,
      host: "0.0.0.0",
      trustProxy: 1,
      roomTtlDays: 30,
      roomsPerMinute: 10,
      readsPerMinute: 120,
      helloTimeoutSeconds: 30,
      pendingSocketsTotal: 500,
      logClientAddress: "truncated",
    });
    expect(c.databasePath.endsWith("knurl.db")).toBe(true);
  });

  it("reads values and rejects nonsense", () => {
    expect(loadConfig({ PORT: "9000", TRUST_PROXY: "false", ROOM_TTL_DAYS: "0" })).toMatchObject({
      port: 9000,
      trustProxy: false,
      roomTtlDays: 0,
    });
    expect(loadConfig({ DATABASE_PATH: ":memory:" }).databasePath).toBe(":memory:");
    expect(loadConfig({ TRUST_PROXY: "2" }).trustProxy).toBe(2);
    expect(loadConfig({ TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: "0" }).trustProxy).toBe(false);
    expect(loadConfig({ PENDING_SOCKETS_TOTAL: "2000" }).pendingSocketsTotal).toBe(2000);
    expect(() => loadConfig({ PENDING_SOCKETS_TOTAL: "5" })).toThrow("PENDING_SOCKETS_TOTAL");
    expect(() => loadConfig({ PORT: "abc" })).toThrow("PORT");
    expect(() => loadConfig({ TRUST_PROXY: "maybe" })).toThrow("TRUST_PROXY");
    expect(loadConfig({ LOG_CLIENT_ADDRESS: "None" }).logClientAddress).toBe("none");
    expect(loadConfig({ LOG_CLIENT_ADDRESS: "full" }).logClientAddress).toBe("full");
    expect(() => loadConfig({ LOG_CLIENT_ADDRESS: "hashed" })).toThrow("LOG_CLIENT_ADDRESS");
  });
});
