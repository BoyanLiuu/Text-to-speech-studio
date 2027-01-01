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

/**
 * What an identity provider knows about somebody that this product does not.
 *
 * Both nullable: a Clerk account need not carry either, and the server must not
 * invent them — `<id>@mock.invalid` was exactly that mistake, and it surfaced on
 * the screen whose job is naming the account that was refused.
 */
export type ClerkProfile = {
  readonly displayName: string | null;
  readonly email: string | null;
};

/**
 * The allowlist question, asked of a row that exists.
 *
 * Split out because there are now two ways to reach it — a row that was already
 * there and one just created — and the rule must not be written twice. D009
 * makes "signed in" and "allowed in" different answers; this is the second one.
 */
const verdict = (user: User): IdentityResult =>
  user.allowlisted
    ? { ok: true, user }
    : {
        ok: false,
        code: "NOT_ALLOWED",
        message: "This account is not on the allowlist.",
        user,
      };

export const resolveIdentity = async (
  /** The Clerk subject, or `null` when nobody is signed in. */
  clerkUserId: string | null,
  /**
   * The profile, fetched **only when a row is created**.
   *
   * A function rather than a value, so that an account that already exists
   * costs no Clerk call — see the early return below. And a function rather than
   * this module calling Clerk itself, for the reason at the top:
   * `packages/server` must stay free of `@clerk/nextjs/server`.
   *
   * Optional, because the check suites create their own rows and have no Clerk
   * to ask. A row created without it simply has no name or address, which is
   * the same state every row had before this existed.
   */
  readProfile?: () => Promise<ClerkProfile>,
): Promise<IdentityResult> => {
  if (clerkUserId === null) return NO_SESSION;

  /**
   * The common case, and the reason this is a read before a write.
   *
   * An account that already exists must cost nothing beyond this query — in
   * particular it must not ask Clerk for a profile, which is a Backend API call
   * and would then sit in front of every authorized request. Returning early is
   * what keeps `readProfile` to at most one call per account, ever.
   */
  const existing = await prisma.user.findUnique({ where: { clerkUserId } });
  if (existing !== null) return verdict(existing);

  /**
   * Nobody has an account here yet, so one is created — and refused.
   *
   * Signing up with Google creates a Clerk account, not an account here. Before
   * this, an unknown subject was refused forever with nothing recording that
   * they had tried: a refusal with no way forward, and no trace to allowlist.
   *
   * **`allowlisted` is not set below.** The column defaults to FALSE, which is
   * the direction this has to fail in — admitting is a deliberate act, and the
   * schema's own note says a row created by any future code path must be denied
   * until something deliberately allows it. Naming the field here, even as
   * `false`, would put the decision in two places.
   */

  /**
   * Fetched before the create, so a new row arrives with a name and an address.
   *
   * **Swallowed if Clerk cannot answer**, rather than retried or propagated: the
   * row is created without the profile rather than not created at all, because
   * the account existing is what lets somebody be allowlisted and a failed
   * lookup must not cost them that. A missing name is recoverable; a missing
   * account is somebody locked out with nothing to point at.
   */
  const profile = await readProfile?.().catch(() => null);

  /**
   * `upsert`, not `create`, even though the row was just checked for.
   *
   * `clerkUserId` is unique, so two parallel first requests race between the
   * read above and this write, and the loser of a plain `create` gets a
   * constraint violation on a read path. `update: {}` makes the second one a
   * no-op rather than a write that could undo a hand-made allowlist entry.
   */
  const user = await prisma.user.upsert({
    where: { clerkUserId },
    update: {},
    create: {
      clerkUserId,
      displayName: profile?.displayName ?? null,
      email: profile?.email ?? null,
    },
  });

  return verdict(user);
};
