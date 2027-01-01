import { SignIn } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Suspense } from "react";
import { MockApiBoundary } from "@/components/mock-api-boundary";
import { MockOnly } from "@/components/mock-only";
import { MockSignIn } from "@/features/auth/mock-sign-in";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Gated, unlike the landing page and the demos. Signing in IS the mock — the
 * identities and the session both come from it — so without the mock this
 * route has nothing to offer, and saying so is the honest answer.
 *
 * Two gates, not one. `MockOnly` decides whether the screen exists in this
 * build; `MockApiBoundary` waits for the service worker before the screen that
 * depends on it renders. The second alone is not enough any more: since M05 it
 * passes straight through in a real build, which left this page offering
 * identity buttons that threw on click.
 */
export default function SignInPage() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-16">
      <MockOnly instead={<ClerkSignIn />}>
        <MockApiBoundary>
          <MockSignIn />
        </MockApiBoundary>
      </MockOnly>
    </div>
  );
}

/**
 * What a real build shows here: Clerk.
 *
 * `routing="hash"` rather than a `[[...sign-in]]` catch-all. The catch-all is
 * Clerk's default recommendation and would mean restructuring a route the mock
 * suite already drives; hash routing keeps every sub-step of sign-in on this one
 * path, so `/sign-in` means the same thing in both builds.
 *
 * Wrapped in `<Suspense>` because this is a Server Component page and the
 * component reads request data. Without it, a build with `cacheComponents`
 * enabled fails rather than warns.
 *
 * `fallbackRedirectUrl="/home"`, because Clerk's default lands on `/` — which is
 * the public landing page, outside the workspace group, and asks for no session
 * at all. Signing in and arriving somewhere that never says who you are reads as
 * a sign-in that silently failed; it also means no account row is created,
 * because nothing has yet asked. `fallback` rather than `force` so a deep link
 * somebody was bounced from still wins.
 */
const ClerkSignIn = () => (
  <Suspense
    fallback={
      <p className="text-muted-foreground text-sm" role="status">
        Loading sign-in…
      </p>
    }
  >
    <SignIn routing="hash" fallbackRedirectUrl="/home" />
  </Suspense>
);
