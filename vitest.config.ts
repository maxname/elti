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
  },
});
