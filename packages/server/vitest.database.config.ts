import { config } from "dotenv";
import { defineConfig } from "vitest/config";

// This config is the entrypoint for the checks, so it is what fills
// `process.env`. `@readalong/server` reads the variables and never loads them —
// see `src/database/env.ts` for why a library resolving the repository root
// from its own file path is wrong the moment a bundler emits it elsewhere.
config({ path: new URL("../../.env", import.meta.url) });

/**
 * The checks that need the shared Supabase project.
 *
 * A config of their own, not a flag: vitest 5 removed `--include`, and the
 * default pattern collects `*.test.ts` only — which is the point. `pnpm test`
 * and therefore `pnpm check` must stay runnable with no database, so these
 * files are named `*.check.ts` and are unreachable except through
 * `pnpm verify:db`.
 */
export default defineConfig({
  test: {
    include: ["scripts/**/*.check.ts"],
    // Stops the run before it starts if a worker is up — see the file for why
    // that is worth a guard rather than a note.
    globalSetup: ["scripts/no-worker.setup.ts"],
    // One at a time. Every app in this workspace draws on one Supabase project
    // whose session pooler allows fifteen clients in total, and a file is a
    // process with a pool of its own.
    fileParallelism: false,

    // Vitest defaults to 5000 ms, and these checks make roughly a dozen
    // sequential round trips to a pooler in another region. Measured at 4.0-4.3
    // seconds — so the default was not "comfortable", it was a coin toss: one
    // run in three failed at 5003 ms while the other two passed, which is the
    // worst possible way for the only verification this slice ships to behave.
    //
    // Generous rather than tuned. The number exists to distinguish "the network
    // is slow" from "this hangs", and nothing here is a performance assertion.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
