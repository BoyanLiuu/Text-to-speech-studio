import type { Metadata } from "next";
import { MockApiBoundary } from "@/components/mock-api-boundary";
import { MockSignIn } from "@/features/auth/mock-sign-in";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Gated, unlike the landing page and the demos. Signing in IS the mock — the
 * identities and the session both come from it — so without the mock this
 * route has nothing to offer, and saying so is the honest answer.
 */
export default function SignInPage() {
  return (
    <MockApiBoundary>
      <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 py-16">
        <MockSignIn />
      </div>
    </MockApiBoundary>
  );
}
