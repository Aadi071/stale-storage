import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 30_000,
    sequence: { concurrent: true },
    // Browsers keep the processor busy. With more at once, tests that wait for something get unreliable.
    maxConcurrency: 3,
    maxWorkers: "50%",
  },
});
