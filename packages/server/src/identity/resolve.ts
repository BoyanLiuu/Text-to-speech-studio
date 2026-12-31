import type { User } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

/**
 * Re-exported so the web app's `authorized` wrapper can name what a handler
 * receives without reaching into the generated client. The generated path is an
 * implementation detail of this package; the account a request belongs to is its
 * interface.
 */
export type { User };

/**
 * Who a request belongs to, and whether they are allowed in.
 *
 * **Clerk is resolved by the caller, not here.** This takes a subject and never
 * imports `@clerk/nextjs/server`, because that import drags React's client
 * context into everything downstream — and `packages/server` is imported by the
 * worker, a plain Node process, and by the database check suites, which run in a
 * node environment where `React.createContext` does not exist. The web app's
 * `authorized` wrapper calls `auth()` and passes the result in.
 *
 * ### What used to be here
 *
 * An `x-mock-identity` header, honoured when `MOCK_IDENTITY=enabled`. It was the
 * pre-Clerk mechanism and it is **gone**, not disabled, because a route that
 * believes a client-supplied identity header is an impersonation endpoint — and
 * that flag took effect the moment it was set, with no rebuild and nothing in the
 * build output to show for it. A disabled impersonation endpoint is still one.
 *
 * Both questions are answered in the order the product asks them: is there a
 * session, and is that session allowed in. They are different answers (D009), and
 * the second comes from the `allowlisted` column rather than from a list in code,
 * because §7 wants the allowlist "enforced independently" of an account existing.
 */
export type IdentityResult =
  | { readonly ok: true; readonly user: User }
  | {
      readonly ok: false;
      readonly code: "UNAUTHENTICATED" | "NOT_ALLOWED";
      readonly message: string;
    };

/**
 * One answer for two different situations, and the sameness is deliberate.
 *
 * No subject and no row are distinct facts, and neither is told apart in the
 * reply: saying "that account exists, it is just not linked here" hands a caller
 * something they have not earned, and so does implying that a different
 * configuration would have let them in.
 *
 * A constant rather than the one-parameter function this used to be — both
 * callers passed the same string, so the parameter only made it look as though
 * they might not.
 */
const NO_SESSION: IdentityResult = {
  ok: false,
  code: "UNAUTHENTICATED",
  message: "No active session.",
};

export const resolveIdentity = async (
  /** The Clerk subject, or `null` when nobody is signed in. */
  clerkUserId: string | null,
): Promise<IdentityResult> => {
  if (clerkUserId === null) return NO_SESSION;

  const user = await prisma.user.findUnique({ where: { clerkUserId } });

  // Unauthenticated, not "not allowed": a Clerk account can exist without an
  // account here — signing up with Google creates the former, not the latter —
  // so there is nothing yet to allow.
  if (user === null) return NO_SESSION;

  if (!user.allowlisted) {
    return {
      ok: false,
      code: "NOT_ALLOWED",
      message: "This account is not on the allowlist.",
    };
  }

  return { ok: true, user };
};
