import {
  jobSummarySchema,
  retryStageRequestSchema,
} from "@readalong/shared/contracts";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { findJobSummary, retryStage } from "@readalong/server/repositories";

/**
 * Retry one stage of a failed job.
 *
 * Refused unless the stage has **definitely failed**. A stage whose outcome is
 * unknown is refused here and not merely hidden in the UI, because retrying it
 * could pay the provider twice for the same synthesis — and the UI is not the
 * authorization boundary.
 */
type Context = { params: Promise<{ id: string }> };

export const POST = authorized<Context>(async (user, request, context) => {
  const { id } = await context.params;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return apiError("VALIDATION_FAILED", "Body is not valid JSON.");
  }

  const parsed = retryStageRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return apiError("VALIDATION_FAILED", "Expected a stage to retry.");
  }

  const outcome = await retryStage({
    ownerId: user.id,
    jobId: id,
    stage: parsed.data.stage,
  });
  if (!outcome.ok) return apiError(outcome.code, outcome.message);

  const job = await findJobSummary(user.id, outcome.jobId);
  if (job === null) {
    return apiError(
      "DEPENDENCY_UNAVAILABLE",
      "The job could not be read back.",
    );
  }

  /**
   * The job summary, which is what the caller parses.
   *
   * `jobs-view.tsx` passes `jobSummarySchema` to `apiPost` and the mock returns
   * one. An earlier version answered `createGenerationResponseSchema`, and the
   * failure mode was worse than a wrong shape: `safeParse` throws
   * `ApiContractError`, `onSuccess` never runs so the list is never refreshed,
   * and the error branch only catches `ApiRequestError` — so the row looked
   * untouched, the user clicked Retry again, and every click reserved another
   * stage's worth.
   */
  return apiOk(jobSummarySchema, job);
});
