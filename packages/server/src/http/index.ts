/**
 * The HTTP surface of the server package: how a route answers, and who it
 * answers for.
 *
 * Route handlers themselves live in `apps/web/src/app/api`, because that is
 * where Next.js looks for them. Everything they need in order to be correct
 * lives here, so a handler is a few lines of wiring and not a place where
 * authorization decisions get re-made.
 */
// `authorized` is NOT here. It needs Clerk's `auth()`, and importing
// `@clerk/nextjs/server` into this package would put React's client context on
// the worker's import path and in every node-environment test. It lives in
// `apps/web/src/lib/http/authorized.ts`, which calls `resolveIdentity` with the
// subject it resolves.
export { apiError, apiOk } from "./responses.ts";
export { parseRange, type RangeRequest } from "./range.ts";
