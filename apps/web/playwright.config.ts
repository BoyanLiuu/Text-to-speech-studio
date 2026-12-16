import { defineConfig, devices } from "@playwright/test";

const PORT = 3043;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // The reader is a mobile-first surface (D027), and the offline guarantee
    // has to hold on the viewport where the sheet navigation renders instead of
    // the sidebar — that is a different component tree, with its own imports.
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    // Production build, not `dev`: the development server fetches source maps
    // and runs a hot-reload websocket, so "no external requests" can only be
    // asserted honestly against the artefact that would actually ship.
    command: "pnpm build && pnpm start",
    url: BASE_URL,
    // A stale server from a previous run would be built from different sources
    // and silently invalidate every assertion here, so always rebuild.
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      // The explicit opt-in that `pnpm build` deliberately does NOT carry. The
      // flag is inlined at build time, so this is what puts the mock API into
      // the bundle under test; a plain `pnpm build` ships none of it, which is
      // what keeps a real deployment from serving a mock sign-in. See
      // `src/mocks/enabled.ts`.
      NEXT_PUBLIC_MOCK_API: "enabled",
    },
  },
});
