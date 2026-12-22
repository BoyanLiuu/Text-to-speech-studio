import {
  documentLibrarySchema,
  parseDocumentQuery,
} from "@readalong/shared/contracts";
import { apiError, apiOk, authorized } from "@readalong/server/http";
import { queryLibrary } from "@readalong/server/repositories";

/**
 * The library.
 *
 * The search params are read by `parseDocumentQuery` from `packages/shared`,
 * which is the same function the mock calls — so "an invalid filter is refused
 * identically by both implementations" is structural rather than a promise. It
 * used to be two verbatim copies of the same extraction, which is how such a
 * promise quietly stops holding.
 */
export const GET = authorized(async (user, request) => {
  const parsed = parseDocumentQuery(new URL(request.url).searchParams);

  if (!parsed.success) {
    return apiError(
      "VALIDATION_FAILED",
      "One or more library filters are not valid.",
      { issues: parsed.error.issues.map((issue) => issue.message) },
    );
  }

  return apiOk(documentLibrarySchema, await queryLibrary(user.id, parsed.data));
});
