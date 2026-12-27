#!/usr/bin/env node
import { setup } from "./no-worker.setup.ts";

/**
 * The worker guard as a command, for suites that are not Vitest.
 *
 * `no-worker.setup.ts` is a Vitest `globalSetup` module and exports nothing that
 * runs on its own. The real-mode Playwright suite needs the same check and
 * cannot import it — Playwright loads its files as CommonJS and this package is
 * ESM — so it shells out to this instead. One guard, two callers, no second copy
 * of the `pgrep` logic to drift.
 */
try {
  await setup();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
