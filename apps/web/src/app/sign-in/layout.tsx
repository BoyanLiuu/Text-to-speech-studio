import { ClerkProvider } from "@clerk/nextjs";
import type { ReactNode } from "react";
import { MOCK_API_ENABLED } from "@/mocks/enabled";

/**
 * The provider, scoped to the one route that renders Clerk's own components.
 *
 * **Not the root layout**, which is where `clerk init` puts it and where it has
 * now been found and removed twice in this workspace. From the root it wraps
 * every page, and each one then loads `clerk.browser.js` and `ui.browser.js`
 * from a remote `*.clerk.accounts.dev` origin — measured at eight script
 * requests plus two API calls on pages that need none of them.
 *
 * It buys nothing outside this screen, because `auth()` and `currentUser()` from
 * `@clerk/nextjs/server` work with no provider at all, and every surface in this
 * app reads its session server-side through `resolveIdentity`.
 *
 * ### And gated, not merely scoped
 *
 * `MOCK_API_ENABLED` decides whether it renders at all, because in a mock build
 * this route shows `MockSignIn` and there is no Clerk UI for a provider to
 * serve. Scoping alone was not enough: the page was gated and the layout was
 * not, so a mock build still loaded `clerk.browser.js` from a remote origin —
 * and `tests/e2e/offline-runtime.spec.ts`, which walks every route with
 * cross-origin traffic blocked, timed out on `/sign-in` in both projects. The
 * comment above predicted that failure one layer higher than it happened.
 *
 * The flag is inlined at build time, so in a mock build the provider is absent
 * from the bundle rather than merely unrendered.
 */
export default function ClerkUiLayout({ children }: { children: ReactNode }) {
  if (MOCK_API_ENABLED) return <>{children}</>;
  return <ClerkProvider>{children}</ClerkProvider>;
}
