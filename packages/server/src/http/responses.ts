import { apiErrorSchema, type ApiError } from "@readalong/shared/contracts";
import {
  API_ERROR_RETRYABLE,
  API_ERROR_STATUS,
  type ApiErrorCode,
} from "@readalong/shared/domain";

/**
 * The error body every route answers with.
 *
 * Parsed on the way out, not merely constructed. The client parses rather than
 * casts, so a response this server believes is well-formed and is not would
 * surface in the browser as a schema failure pointing at the *reader*. Validating
 * here puts the failure where the mistake is.
 *
 * The status and the `retryable` flag come from `packages/shared`, which is what
 * keeps the two implementations of `/api/v1` answering alike. Phase 1's mock
 * owned both maps; a code that was 409 there and 422 here is the drift that
 * keeping the mock was supposed to risk.
 */
export const apiError = (
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): Response => {
  const body: ApiError = apiErrorSchema.parse({
    error: {
      code,
      message,
      requestId: crypto.randomUUID(),
      retryable: API_ERROR_RETRYABLE[code],
      ...(details === undefined ? {} : { details }),
    },
  });

  return Response.json(body, { status: API_ERROR_STATUS[code] });
};

/**
 * A success body, validated against its contract before it leaves.
 *
 * The same argument as above and a sharper one: this is where M05 finds out
 * whether the mock was serving a shape the real backend can produce. If a route
 * cannot satisfy the schema the UI already parses, that is the finding phase 1
 * existed to surface, and it should fail loudly in a route handler rather than
 * quietly in a component.
 */
export const apiOk = <T>(
  schema: { parse: (value: unknown) => T },
  value: unknown,
): Response =>
  Response.json(schema.parse(value), {
    // §8: "Private responses no-store". Every body behind `authorized` is
    // identity-scoped, so none of it may be stored by anything between here and
    // the reader.
    //
    // On the response, not on the request. `api-client.ts` does send
    // `cache: "no-store"`, and that only governs the one caller: an intermediary
    // proxy, a prefetch, or a future server-side fetch would be free to keep a
    // copy of somebody's library. The requirement belongs where the data is.
    headers: { "cache-control": "no-store" },
  });
