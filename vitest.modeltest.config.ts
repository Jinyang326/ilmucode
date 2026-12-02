/**
 * Vitest config for the model test harness only — `npm test` keeps using
 * vitest.config.ts with its src/** include, so this file never picks up the
 * unit suites and `npm test` never runs the model calls.
 * test.env is filled from .env.local via loadEnv so ILMU_API_KEY reaches the
 * test without anything printing it.
 */
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["scripts/model-test/**/*.test.ts"],
    testTimeout: 10 * 60 * 1000,
    env: loadEnv("test", process.cwd(), ""),
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
