/**
 * The HTTP surface of the server package: how a route answers, and who it
 * answers for.
 *
 * Route handlers themselves live in `apps/web/src/app/api`, because that is
 * where Next.js looks for them. Everything they need in order to be correct
 * lives here, so a handler is a few lines of wiring and not a place where
 * authorization decisions get re-made.
 */
export { authorized } from "./authorized.ts";
export { apiError, apiOk } from "./responses.ts";
export { parseRange, type RangeRequest } from "./range.ts";
