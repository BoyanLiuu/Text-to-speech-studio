import {
  jobListSchema,
  paginationQuerySchema,
} from "@readalong/shared/contracts";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { listJobs } from "@readalong/server/repositories";

/**
 * The jobs dashboard.
 *
 * Polled while anything is running and not once it is not (D022) — the stopping
 * is the client's, and what makes it possible is that `status` is derived from
 * the stages, so a finished job reads as finished without anything having had to
 * write that fact.
 */
export const GET = authorized(async (user, request) => {
  // The shared schema, not four hand-rolled comparisons. It already encodes
  // these rules and is what the mock parses with — two copies had already
  // drifted on the refusal message and on whether `details.issues` comes back.
  const parsed = paginationQuerySchema.safeParse({
    offset: new URL(request.url).searchParams.get("offset") ?? undefined,
    limit: new URL(request.url).searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    // Refused rather than clamped: a limit of 500 served silently as 100 is a
    // caller paging through a list whose shape it has been told wrongly.
    return apiError("VALIDATION_FAILED", "Offset or limit is out of range.", {
      issues: parsed.error.issues.map((issue) => issue.message),
    });
  }
  const { offset, limit } = parsed.data;

  const page = await listJobs(user.id, offset, limit);
  const nextOffset = offset + limit;

  return apiOk(jobListSchema, {
    items: page.items,
    total: page.total,
    offset,
    limit,
    nextOffset: nextOffset < page.total ? nextOffset : null,
  });
});
