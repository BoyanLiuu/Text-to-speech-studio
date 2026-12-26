import type { Metadata } from "next";
import Link from "next/link";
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
      <MockOnly instead={<NoMockSignIn />}>
        <MockApiBoundary>
          <MockSignIn />
        </MockApiBoundary>
      </MockOnly>
    </div>
  );
}

/**
 * What a real build says here.
 *
 * Not "this build has no backend", which is what the shared gate used to say and
 * is no longer true — there is a backend, it is just not reachable from a screen
 * that exists to hand out mock sessions. Clerk replaces this at M09.
 */
const NoMockSignIn = () => (
  <div className="space-y-3 text-sm">
    <h1 className="text-base font-semibold">No sign-in in this build</h1>
    <p className="text-muted-foreground">
      Mock sign-in hands an allowlisted session to anyone who clicks, so it is
      compiled in only when{" "}
      <code>NEXT_PUBLIC_MOCK_API=&quot;enabled&quot;</code>. Google sign-in
      through Clerk replaces it at M09.
    </p>
    <p className="text-muted-foreground">
      The API itself is running and answering — this page is the one thing that
      cannot exist here.{" "}
      <Link className="underline" href="/demo">
        The demos
      </Link>{" "}
      need no account.
    </p>
  </div>
);
