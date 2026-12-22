import type { User } from "../generated/prisma/client.ts";
import { MOCK_IDENTITY_HEADER } from "@readalong/shared/domain";
import { prisma } from "../database/index.ts";

/**
 * Who a request belongs to, before Clerk exists.
 *
 * Clerk arrives at M09. Until then the only thing a request can say about its
 * caller is a header, and **a route that believes a client-supplied identity
 * header is an impersonation endpoint** — exactly the mock sign-in problem
 * ("hands a session to whoever clicks a button") moved to the server, where
 * there is no service worker to make it obviously a prototype.
 *
 * So the header is read only when `MOCK_IDENTITY` is explicitly enabled, and
 * that variable is deliberately **not** `NEXT_PUBLIC_`: it is a server-side
 * switch that cannot be set by a build that merely forgot to unset it, and
 * cannot be read or implied from the bundle. Unset, every route answers 401
 * however well-formed the request is.
 *
 * The direction of failure is the design: a missing flag denies, and never
 * admits.
 *
 * It is **not** the same shape as `NEXT_PUBLIC_MOCK_API`, and the difference
 * matters. That one is inlined at build time, so a plain `pnpm build`
 * *provably* cannot contain the mock API — the code is not in the bundle. This
 * one is read at call time, so setting it in a deployment dashboard turns
 * `x-mock-identity` into impersonation of any allowlisted account, with no
 * rebuild and nothing in the build output to show for it. The flag is a
 * development convenience with a production-shaped blast radius, and it goes
 * away at M09 when Clerk makes it unnecessary.
 *
 * Both questions are answered in the same order the mock answers them: is there
 * a session, and is that session allowed in? They are different answers (D009),
 * and the second comes from the `allowlisted` column rather than from a list in
 * code, because §7 wants the allowlist "enforced independently" of an account
 * existing.
 */

export type IdentityResult =
  | { readonly ok: true; readonly user: User }
  | {
      readonly ok: false;
      readonly code: "UNAUTHENTICATED" | "NOT_ALLOWED";
      readonly message: string;
    };

const unauthenticated = (message: string): IdentityResult => ({
  ok: false,
  code: "UNAUTHENTICATED",
  message,
});

/**
 * Whether header-based identity is permitted at all.
 *
 * Read at call time rather than at module load, so a test can set it without
 * reloading the module graph — and so the answer cannot be baked into a bundle.
 */
const mockIdentityEnabled = (): boolean =>
  process.env.MOCK_IDENTITY === "enabled";

export const resolveIdentity = async (
  headers: Headers,
): Promise<IdentityResult> => {
  if (!mockIdentityEnabled()) {
    // Deliberately says nothing about the header. A build without the flag has
    // no sessions of any kind, and telling a caller that a different
    // configuration would have accepted them is an invitation.
    return unauthenticated("No active session.");
  }

  const claimed = headers.get(MOCK_IDENTITY_HEADER);
  if (claimed === null || claimed === "") {
    return unauthenticated("No active session.");
  }

  const user = await prisma.user.findUnique({
    where: { mockIdentity: claimed },
  });
  // An unknown identity is unauthenticated, not "not allowed": there is no
  // account, so there is nothing to allow. Keeping them distinct matters
  // because the two have different answers in the UI — one offers sign-in, the
  // other explains that this account cannot be admitted.
  if (user === null) {
    return unauthenticated("No active session.");
  }

  if (!user.allowlisted) {
    return {
      ok: false,
      code: "NOT_ALLOWED",
      message: "This account is not on the allowlist.",
    };
  }

  return { ok: true, user };
};
