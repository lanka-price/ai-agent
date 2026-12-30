import { defineConfig } from "vitest/config";

// The shell may export NODE_ENV=development. Tests must always run as NODE_ENV=test:
// - src/api/server.ts only auto-starts a listener (port 3000) when NODE_ENV !== "test";
// - src/models/runtime-provider.ts uses the deterministic TEST model provider only in test,
//   otherwise tests make real (budget-limited) LLM calls and time out.
process.env.NODE_ENV = "test";

// Default suite assumes weather is unavailable so slices cannot treat live API data as fixtures.
// dotenv.config() does not override these. Set WEATHER_TEST_LIVE=1 to exercise a real provider.
if (process.env.WEATHER_TEST_LIVE !== "1") {
  process.env.WEATHER_PROVIDER = "unconfigured";
  process.env.WEATHER_API_KEY = "";
}

export default defineConfig({
  test: {
    env: {
      NODE_ENV: "test",
      // With this on, the cleanup and persistence tests delete and write rows in the database named in .env.
      PERSISTENT_SESSION_MEMORY_ENABLED: "false",
      ...(process.env.WEATHER_TEST_LIVE === "1"
        ? {}
        : { WEATHER_PROVIDER: "unconfigured", WEATHER_API_KEY: "" }),
    },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
