import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Unit tests for the web side. They run in jsdom, never in the Tauri webview:
// anything that calls into Rust (src/lib/api.ts) has to be mocked.
export default defineConfig({
  plugins: [react()],
  // As in vite.config.ts: the tests see what a build made the same way would.
  define: {
    __ELTI_ACCOUNT__: JSON.stringify(process.env.ELTI_ACCOUNT === "1"),
  },
  resolve: {
    alias: {
      // The addon names a CommonJS build it does not ship; the browser build takes its ES module, and so do the tests.
      "@xterm/addon-ligatures": fileURLToPath(new URL("node_modules/@xterm/addon-ligatures/lib/addon-ligatures.mjs", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    // The app's tests, the release scripts' and the site's (its pure parts).
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs", "site/src/**/*.test.ts"],
    setupFiles: ["src/test/setup.ts"],
    restoreMocks: true,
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
