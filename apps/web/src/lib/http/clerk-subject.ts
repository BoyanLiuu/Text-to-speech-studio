import { auth, currentUser } from "@clerk/nextjs/server";

/**
 * The Clerk subject for this request, or `null` when nobody is signed in.
 *
 * One function because there are two callers and they must not disagree:
 * `authorized` wraps most routes, and `/api/v1/session` is deliberately not
 * wrapped — its whole job is to answer "is there a session", so a 401 would make
 * the question unaskable. Both had this try/catch written out, and two copies of
 * a rule about what counts as signed out is one too many.
 *
 * **The catch is the rule.** `auth()` throws when `proxy.ts` has not run for this
 * path, and a route reached outside the matcher has no session context — which is
 * a 401, not a server fault. Returning `null` makes that failure closed; letting
 * it propagate would answer 500 and, worse, would read as an outage rather than
 * as an unauthenticated request.
 */
export const clerkSubject = async (): Promise<string | null> => {
  try {
    const { userId } = await auth();
    return userId;
  } catch {
    return null;
  }
};

/**
 * The name and address Clerk holds, for a row being created.
 *
 * `currentUser()`, not `auth()`: the session token carries the subject and not
 * the profile, so this is a Clerk Backend API call. That is why it is a function
 * handed to `resolveIdentity` rather than a value — it runs at most once per
 * account, when the row is first created, and never on an authorized request
 * that already has one.
 *
 * `fullName` can be empty for an account that signed up with an address and no
 * name, and `primaryEmailAddress` can be absent for a username-only one. Both
 * become `null` rather than a placeholder: the access-denied screen names the
 * refused account, and a made-up address there is worse than none.
 */
export const clerkProfile = async (): Promise<{
  displayName: string | null;
  email: string | null;
}> => {
  const user = await currentUser();
  return {
    displayName: user?.fullName ?? null,
    email: user?.primaryEmailAddress?.emailAddress ?? null,
  };
};
