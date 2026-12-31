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
      readonly code: "UNAUTHENTICATED";
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly code: "NOT_ALLOWED";
      readonly message: string;
      /**
       * Carried even though the request is refused, because we know exactly who
       * this is — they are signed in, just not admitted (D009).
       *
       * `/api/v1/session` needs it: without it the route answered `null`, the
       * browser showed a sign-in screen, and Clerk showed the same person
       * signed in. A loop with no way out, and `WorkspaceGate` already had the
       * screen for this state with nothing able to reach it.
       */
      readonly user: User;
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

  /**
   * Created on first sight, denied, in one statement.
   *
   * Signing up with Google creates a Clerk account, not an account here — and
   * before this, an unknown subject was refused forever with nothing recording
   * that they had tried. They saw a refusal with no way forward and left no
   * trace to allowlist.
   *
   * `upsert` rather than find-then-create: `clerkUserId` is unique, so two
   * parallel requests from a new account race, and the loser of a
   * find-then-create gets a constraint violation on a read path. The upsert is
   * one atomic statement and `update: {}` makes the second one a no-op rather
   * than a write that could undo a hand-made allowlist entry.
   *
   * **`allowlisted` is not set here.** The column defaults to FALSE, which is the
   * direction this has to fail in — admitting is a deliberate act, and the
   * schema's own note says a row created by any future code path must be denied
   * until something deliberately allows it. Naming the field here, even as
   * `false`, would put the decision in two places.
   */
  const user = await prisma.user.upsert({
    where: { clerkUserId },
    update: {},
    create: { clerkUserId },
  });

  if (!user.allowlisted) {
    return {
      ok: false,
      code: "NOT_ALLOWED",
      message: "This account is not on the allowlist.",
      user,
    };
  }

  return { ok: true, user };
};
