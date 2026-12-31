import { defineConfig } from "vitest/config";

/** For the unit tests of every package. */
export default defineConfig({
  test: {
    // Only stops what hangs: on a busy computer a good test can take ten times as long. One that is about time says so itself.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
