import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 20_000,
    hookTimeout: 40_000,
    // Every file starts its own server with its own database, so files run in parallel.
    fileParallelism: true,
    maxWorkers: 6,
  },
});
