"use client";

import { useEffect, useState, type ReactNode } from "react";
import { startMockApi } from "@/mocks/browser";
import { MOCK_API_ENABLED } from "@/mocks/enabled";

/**
 * Blocks rendering until the mock API is serving.
 *
 * This is M01's "mock initialization before fetch" criterion. A query-enabled
 * component that mounts before the service worker controls the page sends its
 * first request to the Next server, gets a 404, and lands in an error state the
 * design never specified. Blocking the first paint on one service-worker
 * registration is the cheapest correct answer; an interstitial would flash on
 * every load, and retrying on failure would mask a worker that never
 * registered at all.
 *
 * **It is a separate module, loaded with `ssr: false`, on purpose.** `msw`
 * declares `"node": null` for its `./browser` export, so Turbopack cannot
 * resolve it in the server-rendering graph at all — the build fails with
 * `Module not found: Can't resolve 'msw/browser'` even though the code never
 * runs there. Keeping the only import of it behind a client-only boundary is
 * what keeps `msw/browser` out of that graph. Merging this back into
 * `providers.tsx` breaks `pnpm build`.
 *
 * The whole file disappears at M05, when real route handlers replace the mock.
 */
const MockApiGate = ({ children }: { children: ReactNode }) => {
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    startMockApi().then(
      () => {
        if (!cancelled) setReady(true);
      },
      (cause: unknown) => {
        if (!cancelled) {
          setFailure(cause instanceof Error ? cause : new Error(String(cause)));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (failure !== null) {
    // Two very different reasons to be here, and conflating them sends whoever
    // hits it to the wrong place. A build without the flag is working exactly
    // as designed — telling that person to reinstall a service worker would
    // have them "fix" the control deliberately keeping the mock out of a
    // deployed build.
    return (
      <div className="flex min-h-dvh items-center justify-center p-8">
        <div className="max-w-md space-y-2 text-sm">
          {MOCK_API_ENABLED ? (
            <>
              <h1 className="text-base font-semibold">
                The mock API did not start
              </h1>
              <p className="text-muted-foreground">
                Phase 1 serves every API response from a service worker. Without
                it there is no data at all, so the app stops here rather than
                showing empty screens that look like real ones.
              </p>
              <p className="text-muted-foreground">
                Check that <code>public/mockServiceWorker.js</code> exists — run{" "}
                <code>pnpm --filter @readalong/web msw:init</code> if it does
                not.
              </p>
            </>
          ) : (
            <>
              <h1 className="text-base font-semibold">
                This build has no backend
              </h1>
              <p className="text-muted-foreground">
                Nothing is broken. Text To Speech Studio is at phase 1, where
                the whole application runs against a mock API, and this build
                was compiled without it — so there is no data, and no way to
                sign in.
              </p>
              <p className="text-muted-foreground">
                That is deliberate: the mock sign-in grants an allowlisted
                session to anyone who clicks it, so it is compiled in only by{" "}
                <code>pnpm dev</code> and the test runner, never by a plain{" "}
                <code>pnpm build</code>.
              </p>
            </>
          )}
          <p className="break-words font-mono text-xs">{failure.message}</p>
        </div>
      </div>
    );
  }

  if (!ready) return null;

  return children;
};

export default MockApiGate;
