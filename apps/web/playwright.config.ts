import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 18732);
const record = Boolean(process.env.RECORD);
// E2E_BASE_URL runs the tests against an already running Knurl (for example the Docker image).
const external = process.env.E2E_BASE_URL;

// Runs against the production build: the bundled server serving the built web app.
// Build first (pnpm build at the repo root; `pnpm e2e` does both).
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: external ?? `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    ...(record && { video: { mode: "on", size: { width: 640, height: 800 } } }),
  },
  webServer: external
    ? undefined
    : {
        command: "node ../server/dist/main.js",
        url: `http://127.0.0.1:${PORT}/healthz`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          PORT: String(PORT),
          HOST: "127.0.0.1",
          DATABASE_PATH: ":memory:",
          PUBLIC_DIR: "dist",
          LOG_LEVEL: "warn",
        },
      },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
