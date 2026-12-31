import { buildApp } from "./app";
import { loadConfig } from "./config";
import { Store } from "./store";

const config = loadConfig();
const store = new Store(config.databasePath);
const app = await buildApp({
  store,
  publicDir: config.publicDir,
  logger: { level: config.logLevel },
  trustProxy: config.trustProxy,
  roomsPerMinute: config.roomsPerMinute,
  readsPerMinute: config.readsPerMinute,
  helloTimeoutMs: config.helloTimeoutSeconds * 1000,
  pendingSocketsTotal: config.pendingSocketsTotal,
  logClientAddress: config.logClientAddress,
  training: config.training,
  trialModels: config.trialModels,
  cameraOnTv: config.cameraOnTv,
  twoHomes: config.twoHomes,
  roomTtlMs: config.roomTtlDays * 24 * 60 * 60 * 1000,
});

const shutdown = (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  void app
    .close()
    .then(() => store.close())
    .finally(() => process.exit(0));
};
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

await app.listen({ port: config.port, host: config.host });
app.log.info(
  `Knurl is running; database at ${config.databasePath}${config.publicDir ? `, serving ${config.publicDir}` : ""}`,
);
