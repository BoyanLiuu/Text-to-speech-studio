import path from "node:path";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

// The entrypoint fills `process.env`, exactly as `packages/server`'s database
// config does and for the same reason — see `src/database/env.ts` there.
config({ path: new URL("../../.env", import.meta.url) });

// No identity flag here any more. These checks mock `@/lib/http/clerk-subject`
// per file, so "who is signed in" is a stub in the test rather than a
// server-side switch that had to be set for the suite to pass — and the switch
// it replaced could be set anywhere, which was the problem with it.

/**
 * The checks that call real route handlers against the shared Supabase project.
 *
 * A config of its own for the same reason `packages/server` has one: `pnpm test`
 * and therefore `pnpm check` must stay runnable with no database, so these files
 * are `*.check.ts` and are unreachable except through `pnpm verify:db`.
 *
 * `node`, not `jsdom`. These import route handlers, which import Prisma.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.check.ts"],
    // One file at a time — one Supabase project, fifteen session clients across
    // every app in the workspace, and a file is a process with its own pool.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
});
