import { AI_NAMES } from "@knurl/protocol/training";
import { dirname, join, resolve } from "node:path";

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
  /**
   * Training pictures. Without a code no phone can send any, and the server only looks after those it has. `visitors`: room
   * for what comes from others, and whether the camera page asks everybody for it.
   */
  training:
    | {
        dir: string;
        code: string | undefined;
        maxBytes: number;
        minFreeBytes?: number;
        visitors?: { maxBytes: number; asks: boolean };
        /** The AI services that the owner lets look at pictures and logs, as the pages name them. */
        ai?: string;
      }
    | undefined;
  /** Where the owner can put a camera model that a few phones try: beside the database, so an update keeps it. */
  trialModels: string | undefined;
  /** Whether a phone may show its camera on the TV. */
  cameraOnTv: boolean;
  /** Matches between two homes. Off until every page can do it. */
  twoHomes: boolean;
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
  const databasePath = db === ":memory:" ? ":memory:" : resolve(db ?? "data/knurl.db");
  return {
    port: int("PORT", 8080, 0, 65535),
    host: get("HOST") ?? "0.0.0.0",
    databasePath,
    publicDir: publicDir ? resolve(publicDir) : undefined,
    logLevel: get("LOG_LEVEL") ?? "info",
    trustProxy: trustProxy(get("TRUST_PROXY")),
    roomTtlDays: int("ROOM_TTL_DAYS", 30, 0, 36500),
    roomsPerMinute: int("ROOMS_PER_MINUTE", 10, 1, 10000),
    readsPerMinute: int("READS_PER_MINUTE", 120, 1, 100000),
    helloTimeoutSeconds: int("HELLO_TIMEOUT_SECONDS", 30, 5, 300),
    pendingSocketsTotal: int("PENDING_SOCKETS_TOTAL", 500, 20, 100000),
    logClientAddress: logClientAddress(get("LOG_CLIENT_ADDRESS")),
    training: training(get("TRAINING_CODE"), databasePath, {
      maxMb: int("TRAINING_MAX_MB", 2000, 10, 1_000_000),
      minFreeGb: get("TRAINING_MIN_FREE_GB") && int("TRAINING_MIN_FREE_GB", 5, 1, 1_000_000),
      ask: isOn("TRAINING_ASK", get("TRAINING_ASK"), false),
      visitorsMaxMb: int("TRAINING_VISITORS_MAX_MB", 1000, 10, 1_000_000),
      ai: aiServices(get("TRAINING_AI")),
    }),
    trialModels: databasePath === ":memory:" ? undefined : join(dirname(databasePath), "models"),
    cameraOnTv: isOn("CAMERA_ON_TV", get("CAMERA_ON_TV")),
    twoHomes: isOn("TWO_HOMES", get("TWO_HOMES"), false),
  };
}

/** `unless`: what it is when nobody says anything. A typing mistake is told, or something would be on that someone thinks is off. */
function isOn(name: string, raw: string | undefined, unless = true): boolean {
  const v = raw?.toLowerCase();
  if (v === undefined) return unless;
  if (["true", "yes", "on", "1"].includes(v)) return true;
  if (["false", "no", "off", "0"].includes(v)) return false;
  throw new Error(`${name} must be true or false, got ${raw}`);
}

/** The pictures go beside the database, so they are on the same disk that survives an update. */
function training(
  code: string | undefined,
  databasePath: string,
  o: {
    maxMb: number;
    minFreeGb: number | "" | undefined;
    ask: boolean;
    visitorsMaxMb: number;
    ai: string | undefined;
  },
): Config["training"] {
  const { maxMb, minFreeGb, ask, visitorsMaxMb, ai } = o;
  // Not in the message: it ends up in the log.
  if (code !== undefined && !/^[\x21-\x7e]{20,200}$/.test(code))
    throw new Error("TRAINING_CODE must be at least 20 characters, without spaces or accents");
  // Only with the code can the owner see and delete what others send.
  if (ask && code === undefined) throw new Error("TRAINING_ASK needs a TRAINING_CODE");
  if (databasePath === ":memory:") {
    if (code === undefined) return undefined;
    throw new Error("TRAINING_CODE needs a DATABASE_PATH that is a file");
  }
  return {
    dir: join(dirname(databasePath), "training"),
    code,
    maxBytes: maxMb * 1e6,
    ...(minFreeGb && { minFreeBytes: minFreeGb * 1e9 }),
    ...(code !== undefined && { visitors: { maxBytes: visitorsMaxMb * 1e6, asks: ask } }),
    ...(ai !== undefined && { ai }),
  };
}

/** It stands in the middle of a sentence. Somebody who types "true" or "on" here would be named as a company. */
function aiServices(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > AI_NAMES || /[\p{Cc}<>]/u.test(raw) || /^(true|false|yes|no|on|off|[01])$/i.test(raw))
    throw new Error(`TRAINING_AI must be the names of the AI services, such as "One and Another", got ${raw}`);
  return raw;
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
