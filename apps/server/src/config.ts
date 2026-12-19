import { resolve } from "node:path";

export interface Config {
  port: number;
  host: string;
  /** SQLite file, or ":memory:". */
  databasePath: string;
  /** Built web app to serve, if any. */
  publicDir: string | undefined;
  logLevel: string;
  trustProxy: boolean;
  /** 0 keeps rooms forever. */
  roomTtlDays: number;
  roomsPerMinute: number;
}

/** Reads configuration from environment variables; empty values count as unset. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const get = (name: string) => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };
  const int = (name: string, fallback: number, min: number, max: number) => {
    const raw = get(name);
    const n = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(n) || n < min || n > max)
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${raw}`);
    return n;
  };
  const bool = (name: string, fallback: boolean) => {
    const raw = get(name)?.toLowerCase();
    if (raw === undefined) return fallback;
    if (["1", "true", "yes", "on"].includes(raw)) return true;
    if (["0", "false", "no", "off"].includes(raw)) return false;
    throw new Error(`${name} must be true or false, got ${raw}`);
  };
  const db = get("DATABASE_PATH");
  const publicDir = get("PUBLIC_DIR");
  return {
    port: int("PORT", 8080, 0, 65535),
    host: get("HOST") ?? "0.0.0.0",
    databasePath: db === ":memory:" ? ":memory:" : resolve(db ?? "data/knurl.db"),
    publicDir: publicDir ? resolve(publicDir) : undefined,
    logLevel: get("LOG_LEVEL") ?? "info",
    trustProxy: bool("TRUST_PROXY", true),
    roomTtlDays: int("ROOM_TTL_DAYS", 30, 0, 36500),
    roomsPerMinute: int("ROOMS_PER_MINUTE", 10, 1, 10000),
  };
}
