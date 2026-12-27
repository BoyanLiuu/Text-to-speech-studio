import { defineConfig, devices } from "@playwright/test";

// No dotenv here on purpose. Next loads the root `.env` itself at build and at
// start, and nothing in this process reads the database — the suite reaches it
// only through the browser and through a child process that loads `.env` too.

const PORT = 3045;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * The journeys that drive the REAL backend from a real browser.
 *
 * Separate from `playwright.config.ts`, and it has to be: `NEXT_PUBLIC_MOCK_API`
 * is inlined at build time, so a mock build and a real build are different
 * artefacts. The two suites therefore cannot run at once — they would fight over
 * `.next` — and neither is part of `pnpm check`.
 *
 * ### Why this exists at all
 *
 * Everything else tests one side of a boundary. The mock suite drives a service
 * worker; the `*.check.ts` suites call route handlers as functions with
 * hand-built headers. Three defects shipped in the gap between them, all found by
 * clicking rather than by testing:
 *
 *  - the identity header was wired into one of four request builders, so the
 *    backend was readable and not writable;
 *  - the asset route authorized by header, and `<audio src>` cannot send one;
 *  - the whole private surface was behind a gate that asked whether the mock was
 *    serving.
 *
 * Each passes any test that builds its own request. None survives a browser.
 *
 * ### The worker is a child process
 *
 * Playwright loads spec files as CommonJS and `packages/server` is ESM that uses
 * `import.meta`, so a spec cannot import the worker — it shells out to
 * `drain:e2e` instead. That is also the honest topology: in production the worker
 * IS a separate process.
 *
 * Nothing is substituted. The browser drives the genuine API, the database is
 * real, the HTTP boundary is real, and `say` does the synthesis. Faking the
 * speech was the first attempt and cost more than it saved: an undecodable MP4
 * header made the reader answer "The audio could not be played", which is most of
 * what this suite exists to rule out.
 */
export default defineConfig({
  testDir: "./tests/real",

  // A running worker aborts the run in seconds. Playwright starts `webServer`
  // alongside global setup rather than after it, so the build does begin — it is
  // killed, not waited out.
  globalSetup: "./tests/real/no-worker.setup.ts",

  // One at a time. These share one database and one mock identity, so a parallel
  // run would have two journeys creating and deleting each other's documents.
  fullyParallel: false,
  workers: 1,

  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  timeout: 120_000,

  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },

  // One browser. The point here is the API boundary, not the viewport — the
  // mock suite already runs both.
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],

  webServer: {
    // A production build **without** `NEXT_PUBLIC_MOCK_API`, which is the
    // artefact a deployment would actually ship. That is the whole point: the
    // bugs above were all in code paths that only exist when the mock is absent.
    command: `pnpm build && next start -H localhost -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      // Server-side and read per request, so it belongs here rather than at
      // build time. It is what makes the mock identity header honoured — the
      // stand-in for Clerk until M09.
      MOCK_IDENTITY: "enabled",
    },
  },
});
