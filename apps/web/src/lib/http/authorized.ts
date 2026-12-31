import { apiError } from "@readalong/server/http";
import { resolveIdentity, type User } from "@readalong/server/identity";
import { clerkSubject } from "./clerk-subject";

/**
 * Every authorized route, with the two questions answered before the handler
 * runs.
 *
 * A wrapper rather than a convention. "Remember to call `resolveIdentity` first"
 * is the kind of rule that holds until the twentieth route, and the twentieth
 * route is the one that serves somebody else's documents. Here the handler
 * cannot run without a `User`, because it is a parameter.
 *
 * This is only half of authorization and the weaker half. It establishes WHO is
 * calling; it says nothing about what they may reach. Ownership is enforced in
 * the query — `where: { ownerId: user.id }` — and a route that forgets the
 * filter is just as broken with this wrapper as without it. Tests therefore
 * prove *denial*, since a test showing the owner can read their own documents
 * passes equally well with every filter deleted.
 *
 * `Context` is Next's second argument, carried through rather than dropped. The
 * first version took only `request`, and a one-parameter function is assignable
 * to Next's two-parameter handler type — so wrapping `/documents/[id]` would
 * have compiled cleanly and left the handler with no `params` at all, in a
 * wrapper whose own documentation claims to cover every authorized route.
 *
 * ### Why this lives in `apps/web` and not in `packages/server`
 *
 * Because `auth()` does. Importing `@clerk/nextjs/server` pulls React's client
 * context into whatever imports it, and `packages/server` is imported by the
 * worker — a plain Node process — and by the database check suites, which run in
 * a node environment where `React.createContext` does not exist. Resolving the
 * subject here and passing it to `resolveIdentity` keeps that package free of
 * Clerk entirely, which is the same split `paste` records in its `proxy.ts`.
 */
export const authorized =
  <Context>(
    handler: (
      user: User,
      request: Request,
      context: Context,
    ) => Promise<Response>,
  ) =>
  async (request: Request, context: Context): Promise<Response> => {
    const identity = await resolveIdentity(
      request.headers,
      await clerkSubject(),
    );
    if (!identity.ok) return apiError(identity.code, identity.message);
    return handler(identity.user, request, context);
  };
