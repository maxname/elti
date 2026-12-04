import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Unit tests for the web side. They run in jsdom, never in the Tauri webview:
// anything that calls into Rust (src/lib/api.ts) has to be mocked.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
    restoreMocks: true,
    // The first test of a big screen pays for its cold start, which under
    // coverage on a busy runner has gone past the default 5 s.
    testTimeout: 15_000,
    // `pnpm test:coverage`; CI keeps the report as an artifact.
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/test/**", "src/main.tsx", "src/**/*.d.ts"],
      reporter: ["text-summary", "text", "html", "json-summary", "lcov"],
      reportsDirectory: "coverage",
      // The level reached (R2-15 follow-up: 88.3 % of lines), less a point,
      // so that it cannot drop unnoticed. Raise these as tests are added.
      thresholds: { lines: 87, statements: 85, branches: 79, functions: 81 },
    },
  },
});
