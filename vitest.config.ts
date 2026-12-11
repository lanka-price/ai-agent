import { defineConfig } from "vitest/config";

// The shell may export NODE_ENV=development. Tests must always run as NODE_ENV=test:
// - src/api/server.ts only auto-starts a listener (port 3000) when NODE_ENV !== "test";
// - src/models/runtime-provider.ts uses the deterministic TEST model provider only in test,
//   otherwise tests make real (budget-limited) LLM calls and time out.
process.env.NODE_ENV = "test";

export default defineConfig({
  test: {
    env: { NODE_ENV: "test" },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
