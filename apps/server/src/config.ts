import { resolve } from "node:path";

export interface Config {
  port: number;
  host: string;
  /** SQLite file, or ":memory:". */
  databasePath: string;
  /** Built web app to serve, if any. */
  publicDir: string | undefined;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`PORT must be a port number, got ${env.PORT}`);
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    databasePath: env.DATABASE_PATH === ":memory:" ? ":memory:" : resolve(env.DATABASE_PATH ?? "data/knurl.db"),
    publicDir: env.PUBLIC_DIR ? resolve(env.PUBLIC_DIR) : undefined,
    logLevel: env.LOG_LEVEL ?? "info",
  };
}
