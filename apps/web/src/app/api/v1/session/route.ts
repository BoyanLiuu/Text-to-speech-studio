import { sessionSchema } from "@readalong/shared/contracts";
import { resolveIdentity } from "@readalong/server/identity";
import { apiOk } from "@readalong/server/http";
import { clerkSubject } from "@/lib/http/clerk-subject";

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
export const GET = async (request: Request): Promise<Response> => {
  // Resolved here rather than by `authorized`, because this route is not wrapped
  // in it — see the note above.
  const identity = await resolveIdentity(request.headers, await clerkSubject());

  // `apiOk` for both answers, so the `no-store` header is set in one place
  // rather than written out per branch. §8 wants private responses unstorable,
  // and a session is as private as this product gets.
  if (!identity.ok) return apiOk(sessionSchema.nullable(), null);

  const { user } = identity;
  return apiOk(sessionSchema.nullable(), {
    userId: user.mockIdentity ?? user.id,
    displayName: user.displayName ?? user.mockIdentity ?? user.id,
    /**
     * A placeholder that is visibly a placeholder.
     *
     * `email` is `z.email()` in the contract, so the obvious `?? ""` fails the
     * parse — and a parse failure here is an unhandled throw, which Next answers
     * with a 500 HTML page, which the client reports as `ApiContractError`
     * pointing at the reader. Exactly the failure the voices route carries a
     * note about, written by the same hand an hour earlier.
     *
     * `.invalid` is reserved by RFC 2606 for precisely this: it can never be a
     * real address, so nothing will try to send to it, and it reads as "unset"
     * rather than as data. Today the seed always supplies an email and this
     * never fires; at M09 a Clerk account without one would.
     */
    email: user.email ?? `${user.mockIdentity ?? user.id}@mock.invalid`,
    allowlisted: user.allowlisted,
    mock: true,
  });
};
