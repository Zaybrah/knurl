import { defineConfig } from "@playwright/test";

// Against the built page and server, with drawn boards only. Each test file starts its own Lab in a folder of its own.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
