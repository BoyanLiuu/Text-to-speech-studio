import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    // `jsdom` by default: almost everything under test in phase 1 touches
    // `localStorage` or renders. The pure functions are cheap either way.
    environment: "jsdom",
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // `tests/e2e` belongs to Playwright, which has its own runner. Without this
    // Vitest picks up the spec files and fails on Playwright's imports.
    exclude: ["node_modules/**", "tests/e2e/**"],
  },
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
});
