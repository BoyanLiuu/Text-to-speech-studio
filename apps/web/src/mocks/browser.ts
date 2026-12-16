import { setupWorker, type StartOptions } from "msw/browser";
import { assertMockApiEnabled } from "./enabled";
import { handlers } from "./handlers";
import { discardStaleVersions } from "./store";

/**
 * What to do with a network frame no handler matched. Three outcomes, because a
 * blunt `"error"` would also reject Next's own asset and hot-reload traffic,
 * while a blunt `"bypass"` would let the one thing this project must not do
 * slip through silently.
 *
 * - **Cross-origin: error.** This is the offline guarantee. Phase 1 makes no
 *   external runtime requests (FEATURE_ARCHITECTURE.md §1), so a font, image,
 *   analytics beacon or SDK call reaching here is a defect and says so loudly.
 * - **Unimplemented `/api/`: error.** A component calling an endpoint nobody
 *   wrote should fail at the call, not render an empty state that looks like a
 *   designed one.
 * - **Everything else same-origin: silence.** Documents, `/_next/*`, HMR, the
 *   service worker script itself and the static demo assets are served by Next
 *   and are not the mock API's business.
 *
 * MSW 3 renamed `onUnhandledRequest` to `onUnhandledFrame` and generalised the
 * argument to cover WebSocket frames as well as HTTP, which is why this
 * narrows on `protocol` before touching the request.
 */
const onUnhandledFrame: StartOptions["onUnhandledFrame"] = ({
  frame,
  defaults,
}) => {
  if (frame.protocol !== "http") {
    defaults.warn();
    return;
  }

  const { request } = frame.data as { request: Request };
  const url = new URL(request.url);

  if (
    url.origin !== window.location.origin ||
    url.pathname.startsWith("/api/")
  ) {
    defaults.error();
  }
};

/**
 * Starts the mock API. The acceptance criterion for M01 is "mock
 * initialization before fetch", and the three things below are what that
 * actually requires.
 *
 * 1. **One start per app load, not per mount.** A module-level promise, so a
 *    remount — or React's double-invoked effects in development — awaits the
 *    same start instead of racing a second one.
 * 2. **Callers await it.** `startMockApi()` resolves only once the worker is
 *    controlling the page. Rendering a query-enabled component before that
 *    resolves lets its first request escape to the Next server, which answers
 *    404 and produces a failure state the design never specified.
 * 3. **Unhandled requests are triaged, not waved through.** See
 *    `onUnhandledRequest` above: anything cross-origin, or any `/api/` route
 *    nobody implemented, is reported immediately rather than at the phase gate.
 */

let startPromise: Promise<void> | null = null;

export const startMockApi = (): Promise<void> => {
  if (typeof window === "undefined") {
    // Server render: there is no fetch to intercept, and the mock data path is
    // client-side by design. FEATURE_ARCHITECTURE.md §1 forbids the Next server
    // from making network calls for mock data at all.
    return Promise.resolve();
  }

  startPromise ??= (async () => {
    // Fails closed. A build that nobody declared a prototype serves no mock
    // API, which means no private endpoint answers at all. See `./enabled.ts`.
    assertMockApiEnabled("Starting the mock API");

    discardStaleVersions();

    const worker = setupWorker(...handlers);
    await worker.start({
      onUnhandledFrame,
      serviceWorker: { url: "/mockServiceWorker.js" },
      // MSW's own startup banner, kept: it is the fastest confirmation that the
      // worker is actually controlling the page rather than silently absent.
      quiet: false,
    });
  })();

  return startPromise;
};
