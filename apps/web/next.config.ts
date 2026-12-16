import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `@readalong/shared` ships TypeScript source rather than a build step. One
  // package, no `dist/`, and the contracts the mock layer and the UI share are
  // always the file you are looking at.
  transpilePackages: ["@readalong/shared"],

  // Next's anonymous telemetry is disabled by `NEXT_TELEMETRY_DISABLED=1` in
  // the `dev`, `build` and `start` scripts, NOT here — there is no `telemetry`
  // key in `NextConfig` on Next 16, and adding one fails the typecheck rather
  // than being ignored. FEATURE_ARCHITECTURE.md §1 requires phase 1 to make no
  // external runtime requests; `tests/e2e/offline-runtime.spec.ts` is what
  // actually proves it.
};

export default nextConfig;
