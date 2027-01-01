import { join, resolve } from "node:path";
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
    // Nobody gets matches between two homes by accident.
    expect(["", "off", "on"].map((TWO_HOMES) => loadConfig({ TWO_HOMES }).twoHomes)).toEqual([false, false, true]);
  });

  it("has training pictures only with a long code, beside the database", () => {
    const code = "a-Long-Random-Code-4711";
    expect(loadConfig({}).training?.code).toBeUndefined();
    expect(loadConfig({ DATABASE_PATH: ":memory:" }).training).toBeUndefined();
    expect(loadConfig({ TRAINING_CODE: " ", TRAINING_MAX_MB: "50" }).training?.code).toBeUndefined();
    expect(loadConfig({ DATABASE_PATH: "/data/knurl.db", TRAINING_CODE: code }).training).toEqual({
      dir: join(resolve("/data"), "training"),
      code,
      visitors: { maxBytes: 1e9, asks: false },
      maxBytes: 2_000_000_000,
    });
    expect(loadConfig({ TRAINING_CODE: code, TRAINING_MAX_MB: "50" }).training?.maxBytes).toBe(50_000_000);
    expect(loadConfig({ TRAINING_CODE: code, TRAINING_MIN_FREE_GB: "20" }).training?.minFreeBytes).toBe(20e9);
    expect(() => loadConfig({ TRAINING_CODE: code, TRAINING_MIN_FREE_GB: "0" })).toThrow("TRAINING_MIN_FREE_GB");
    // The message ends up in the log, so the code isn't in it.
    for (const wrong of ["too-short", "with a space in the middle of it", "é".repeat(30)])
      expect(() => loadConfig({ TRAINING_CODE: wrong })).toThrow(/^TRAINING_CODE must be at least 20 characters/);
    expect(() => loadConfig({ TRAINING_CODE: code, DATABASE_PATH: ":memory:" })).toThrow("DATABASE_PATH");
    expect(() => loadConfig({ TRAINING_CODE: code, TRAINING_MAX_MB: "0" })).toThrow("TRAINING_MAX_MB");
  });

  it("asks nobody for pictures unless the owner wants that, and can see them", () => {
    const visitors = (env: NodeJS.ProcessEnv) =>
      loadConfig({ TRAINING_CODE: "a-Long-Random-Code-4711", ...env }).training?.visitors;
    // There is room for others too when nobody is asked: for who has a link for a board session.
    for (const env of [{}, { TRAINING_ASK: "" }, { TRAINING_ASK: "off" }])
      expect(visitors(env)).toEqual({ maxBytes: 1e9, asks: false });
    expect(visitors({ TRAINING_ASK: "true" })).toEqual({ maxBytes: 1e9, asks: true });
    expect(visitors({ TRAINING_VISITORS_MAX_MB: "5000" })).toEqual({ maxBytes: 5e9, asks: false });
    expect(loadConfig({}).training?.visitors).toBeUndefined();
    expect(() => loadConfig({ TRAINING_ASK: "true" })).toThrow("TRAINING_ASK needs a TRAINING_CODE");
    const ai = (TRAINING_AI: string) => loadConfig({ TRAINING_CODE: "x".repeat(20), TRAINING_AI }).training?.ai;
    expect([ai("  "), ai("One and Another")]).toEqual([undefined, "One and Another"]);
    for (const wrong of ["true", "1", "a".repeat(201)])
      expect(() => ai(wrong)).toThrow("TRAINING_AI must be the names");
  });
});
