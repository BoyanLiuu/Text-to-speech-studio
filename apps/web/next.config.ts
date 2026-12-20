import { config } from "dotenv";
import type { NextConfig } from "next";

// The workspace's one `.env`, which lives at the repository root and not here.
//
// Next only reads `.env` from its own project directory, so without this a
// correctly filled-in root `.env` is invisible to the app and every database
// variable reads as unset. The alternative — a second `.env` in `apps/web` — is
// a second copy of a database password.
//
// Loading it here rather than inside `@readalong/server` is deliberate: a
// bundler rewrites `import.meta.url` to the emitted chunk's path, so a library
// resolving the root relative to its own source file resolves it wrongly once
// bundled. Filling `process.env` is the entrypoint's job; reading it is the
// library's.
//
// `dotenv` never overwrites a variable that is already set, which is what a
// deployment needs: on Vercel the platform supplies these and no file exists, so
// this call does nothing and the platform wins.
config({ path: new URL("../../.env", import.meta.url) });

const nextConfig: NextConfig = {
  // `@readalong/shared` ships TypeScript source rather than a build step. One
  // package, no `dist/`, and the contracts the mock layer and the UI share are
  // always the file you are looking at.
  //
  // `@readalong/server` is listed for the same reason and arrives with M05's
  // route handlers. It must never be reachable from a client component: it
  // reaches Postgres, and `packages/shared` exists to be the half that is safe
  // for the browser.
  transpilePackages: ["@readalong/shared", "@readalong/server"],

  // Next's anonymous telemetry is disabled by `NEXT_TELEMETRY_DISABLED=1` in
  // the `dev`, `build` and `start` scripts, NOT here — there is no `telemetry`
  // key in `NextConfig` on Next 16, and adding one fails the typecheck rather
  // than being ignored. FEATURE_ARCHITECTURE.md §1 requires phase 1 to make no
  // external runtime requests; `tests/e2e/offline-runtime.spec.ts` is what
  // actually proves it.
};

export default nextConfig;
