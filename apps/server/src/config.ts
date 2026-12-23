import { resolve } from "node:path";

export interface Config {
  port: number;
  host: string;
  /** SQLite file, or ":memory:". */
  databasePath: string;
  /** Built web app to serve, if any. */
  publicDir: string | undefined;
  logLevel: string;
  /** true/false, or the number of proxy hops in front of the server. */
  trustProxy: boolean | number;
  /** 0 keeps rooms forever. */
  roomTtlDays: number;
  roomsPerMinute: number;
  /** Seconds a WebSocket may stay open before sending hello. */
  helloTimeoutSeconds: number;
  /** WebSockets, across all addresses, that may be open without having sent hello. */
  pendingSocketsTotal: number;
  /** Requests about rooms, past games and stats one address may make per minute. */
  readsPerMinute: number;
  /** How the request log shows client addresses: truncated (default), none, or full. */
  logClientAddress: LogClientAddress;
}

export type LogClientAddress = "truncated" | "none" | "full";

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
  const db = get("DATABASE_PATH");
  const publicDir = get("PUBLIC_DIR");
  return {
    port: int("PORT", 8080, 0, 65535),
    host: get("HOST") ?? "0.0.0.0",
    databasePath: db === ":memory:" ? ":memory:" : resolve(db ?? "data/knurl.db"),
    publicDir: publicDir ? resolve(publicDir) : undefined,
    logLevel: get("LOG_LEVEL") ?? "info",
    trustProxy: trustProxy(get("TRUST_PROXY")),
    roomTtlDays: int("ROOM_TTL_DAYS", 30, 0, 36500),
    roomsPerMinute: int("ROOMS_PER_MINUTE", 10, 1, 10000),
    readsPerMinute: int("READS_PER_MINUTE", 120, 1, 100000),
    helloTimeoutSeconds: int("HELLO_TIMEOUT_SECONDS", 30, 5, 300),
    pendingSocketsTotal: int("PENDING_SOCKETS_TOTAL", 500, 20, 100000),
    logClientAddress: logClientAddress(get("LOG_CLIENT_ADDRESS")),
  };
}

function logClientAddress(raw: string | undefined): LogClientAddress {
  const v = raw?.toLowerCase() ?? "truncated";
  if (v === "truncated" || v === "none" || v === "full") return v;
  throw new Error(`LOG_CLIENT_ADDRESS must be truncated, none or full, got ${raw}`);
}

/**
 * TRUST_PROXY: a hop count (default 1: one reverse proxy such as Traefik or Caddy) uses the address
 * that proxy appended to X-Forwarded-For, so clients cannot spoof theirs. "true" trusts the whole
 * header; "false"/"0" ignores it (the server is reachable directly).
 */
function trustProxy(raw: string | undefined): boolean | number {
  const v = raw?.toLowerCase();
  if (v === undefined) return 1;
  if (["true", "yes", "on"].includes(v)) return true;
  if (["false", "no", "off", "0"].includes(v)) return false;
  const n = Number(v);
  if (Number.isInteger(n) && n > 0 && n <= 10) return n;
  throw new Error(`TRUST_PROXY must be true, false or a number of proxy hops, got ${raw}`);
}
