import { sessionSchema } from "@readalong/shared/contracts";
import { resolveIdentity } from "@readalong/server/identity";
import { apiOk } from "@readalong/server/http";
import { clerkProfile, clerkSubject } from "@/lib/http/clerk-subject";

/**
 * Who, if anyone, is signed in.
 *
 * The one route that is **not** wrapped in `authorized`, and deliberately: its
 * whole job is to answer "is there a session", so refusing an unauthenticated
 * caller with a 401 would make it impossible to ask. It answers `null` instead,
 * exactly as the mock does, and the app shell renders a sign-in screen.
 *
 * `null` covers both refusals on purpose. An account that exists but is not
 * allowlisted is a different state from no account (D009) — but that difference
 * belongs to the screens that act on it, and telling an unauthenticated caller
 * "this identity exists, it is just not allowed" hands them something they have
 * not earned. The allowlist denial surfaces on the routes that do the work.
 */
export const GET = async (): Promise<Response> => {
  // Resolved here rather than by `authorized`, because this route is not wrapped
  // in it — see the note above.
  const identity = await resolveIdentity(await clerkSubject(), clerkProfile);

  /**
   * `null` only when nobody is signed in.
   *
   * A refused **allowlist** answer is a session, and reporting it as `null` was a
   * loop: the browser showed a sign-in screen to somebody Clerk had already
   * signed in, and pressing sign-in returned them to the same screen.
   * `WorkspaceGate` has had the screen for this state — "the user is who they
   * say, and is not admitted" — since phase 1, reachable only through the mock
   * until now.
   *
   * `apiOk` for every answer, so the `no-store` header is set in one place
   * rather than written out per branch. §8 wants private responses unstorable,
   * and a session is as private as this product gets.
   */
  if (!identity.ok && identity.code === "UNAUTHENTICATED") {
    return apiOk(sessionSchema.nullable(), null);
  }

  const { user } = identity;
  return apiOk(sessionSchema.nullable(), {
    userId: user.id,
    /**
     * The row's own id when Clerk supplied no name. Shabby and never wrong — and
     * it only happens for an account that signed up with an address alone.
     */
    displayName: user.displayName ?? user.id,
    email: user.email,
    allowlisted: user.allowlisted,
    /**
     * Always false, because there is no longer any such thing as a mock account
     * in the database — the column that marked one is gone.
     *
     * The field stays in the contract because the mock API still sets it: in
     * mock mode MSW answers this route from local storage and reports `true`.
     * So it distinguishes the two builds, which is all it ever meant.
     */
    mock: false,
  });
};
