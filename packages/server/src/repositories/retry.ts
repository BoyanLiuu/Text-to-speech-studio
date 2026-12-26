import type { StageType } from "@readalong/shared/domain";
import {
  isRetryableStageState,
  type ApiErrorCode,
  type StageState,
} from "@readalong/shared/domain";
import { RATE, formatMicrodollars } from "@readalong/shared/limits";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";
import { jobsOf, readBudget, runningCount } from "./budget.ts";
import { readControls } from "./controls.ts";
import { recordLedgerEvent } from "./ledger.ts";
import { withGlobalQuotaLock } from "./locks.ts";

/**
 * Retrying one stage of a failed job.
 *
 * Under the same owner row lock as admission, for the same reason: **a retry is
 * a reservation**. §4 is explicit — "explicit confirmed-failed stage only,
 * reserve again" — because the first attempt's money settled against a failure
 * and is not reusable. Two retries of one stage arriving together would reserve
 * twice for one piece of work.
 *
 * Only a **confirmed failure** may be retried. A stage whose outcome is unknown
 * is refused here and not merely hidden in the UI: retrying it could pay the
 * provider twice for the same synthesis, and the UI is not the authorization
 * boundary.
 */
export type RetryOutcome =
  | {
      readonly ok: false;
      readonly code: ApiErrorCode;
      readonly message: string;
    }
  | {
      readonly ok: true;
      readonly jobId: string;
      readonly reservedMicrodollars: number;
    };

const refuse = (code: ApiErrorCode, message: string): RetryOutcome => ({
  ok: false,
  code,
  message,
});

export const retryStage = async (input: {
  ownerId: string;
  jobId: string;
  stage: StageType;
}): Promise<RetryOutcome> =>
  prisma.$transaction(
    async (tx) => {
      // Global before owner, the same order admission uses. A retry commits one
      // more stage's worth against the shared cap, so it needs the same
      // serialization — and taking the two locks in the opposite order here
      // would be the deadlock.
      await withGlobalQuotaLock(tx);

      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "text_to_speech_studio"."users"
        WHERE id = ${input.ownerId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) return refuse("NOT_FOUND", "No such account.");

      // A retry commits another stage's worth, so it is a new commitment and
      // the switch applies. §3 permits work already submitted to continue; it
      // does not permit starting more.
      if (!(await readControls(tx)).generationEnabled) {
        return refuse(
          "GENERATION_DISABLED",
          "Generating speech is paused. Nothing was retried, reserved or charged.",
        );
      }

      const job = await tx.generationJob.findFirst({
        where: {
          id: input.jobId,
          ownerId: input.ownerId,
          // Jobs outlive their document on purpose — accounting survives the
          // asset (§4) — so a deleted document's failed stage still appears on
          // the dashboard. Retrying it would reserve money to synthesize text
          // the library no longer has. `admitGeneration` refuses a deleted
          // document and this has to agree.
          document: { deletedAt: null },
        },
        select: {
          id: true,
          documentId: true,
          voiceId: true,
          snapshotId: true,
          reservedMicrodollars: true,
          perStageMicrodollars: true,
          stages: {
            select: { id: true, type: true, state: true, attempt: true },
          },
        },
      });
      // NOT_FOUND for another owner's job as well as a missing one: "that
      // exists but is not yours" confirms an id.
      if (job === null) return refuse("NOT_FOUND", "No such job.");

      const stage = job.stages.find(
        (candidate) => candidate.type === input.stage,
      );
      if (stage === undefined) {
        return refuse("NOT_FOUND", "No such stage on this job.");
      }

      if (!isRetryableStageState(stage.state as StageState)) {
        return refuse(
          "RETRY_NOT_ELIGIBLE",
          stage.state === "NEEDS_RECONCILIATION"
            ? "This stage's outcome is unknown. Retrying could pay for the same synthesis twice, so it cannot be retried until the outcome is established."
            : `A stage can only be retried once it has definitely failed. This one is ${stage.state.toLowerCase()}.`,
        );
      }

      /**
       * `perStageMicrodollars`, never half of the total.
       *
       * `reservedMicrodollars` is the running total and already includes every
       * earlier retry, so halving it charged each retry half as much again as
       * the one before — and demanded that much of the remaining allowance
       * before permitting it. The per-stage figure is fixed at creation for
       * exactly this.
       */
      const perStage = job.perStageMicrodollars;
      const budget = await readBudget(tx);
      const ownJobs = jobsOf(budget, input.ownerId);
      if (perStage > budget.available) {
        return refuse(
          "QUOTA_EXCEEDED",
          `Retrying needs ${formatMicrodollars(perStage)} and only ${formatMicrodollars(Math.max(0, budget.available))} is left this month.`,
        );
      }

      /**
       * The two guards a retry re-enters the running set past.
       *
       * Admission applies both and a retry skipped them, so an owner with two
       * running jobs could retry a third into existence, and
       * generate → fail → generate again → retry-the-old-one left two in-flight
       * jobs for the same document, voice and snapshot — each reserving, each
       * synthesizing the same text. That is what `DUPLICATE_IN_FLIGHT` exists to
       * prevent, enforced in one place and not the other.
       */
      if (runningCount(ownJobs) >= RATE.concurrentJobsPerUser) {
        return refuse(
          "CONCURRENCY_EXCEEDED",
          `${RATE.concurrentJobsPerUser} generations are already running. Wait for one to finish — this is a limit on at-once, not on today.`,
        );
      }

      // The shared at-once limit, applied here for the same reason the per-user
      // one is: a retry puts a stage back into the running set, so a retry that
      // skipped it is a fourth concurrent provider call against a limit of three.
      if (runningCount(budget.allJobs) >= RATE.concurrentJobsGlobal) {
        return refuse(
          "CONCURRENCY_EXCEEDED",
          `${RATE.concurrentJobsGlobal} generations are already running across every account, which is the shared limit. Wait for one to finish.`,
        );
      }

      const duplicate = await tx.generationJob.findFirst({
        where: {
          ownerId: input.ownerId,
          id: { not: job.id },
          documentId: job.documentId,
          voiceId: job.voiceId,
          snapshotId: job.snapshotId,
          audioVersionId: null,
          stages: {
            some: {
              state: {
                in: ["PENDING", "SUBMITTING", "WAITING_PROVIDER", "VALIDATING"],
              },
            },
          },
        },
        select: { id: true },
      });
      if (duplicate !== null) {
        return refuse(
          "DUPLICATE_IN_FLIGHT",
          "This recording is already being made by another job. Nothing was reserved.",
        );
      }

      await tx.generationStage.update({
        where: { id: stage.id },
        data: {
          // Back to the start of its lifecycle, one attempt further on. The row
          // is reused rather than replaced: §7 makes a stage unique per
          // job and type, so attempts are a counter and not more rows.
          state: "PENDING",
          attempt: stage.attempt + 1,
          diagnosticCode: null,
          startedAt: null,
          endedAt: null,
        },
      });

      const updated = await tx.generationJob.update({
        where: { id: job.id },
        data: { reservedMicrodollars: job.reservedMicrodollars + perStage },
        select: { id: true, reservedMicrodollars: true },
      });

      /**
       * The event the old usage page could not show.
       *
       * `reservedMicrodollars` is a running total, so a retried job appeared as
       * one lump entry dated at acceptance — and the retry, the thing that
       * actually committed more money, showed nothing. Keyed by the NEW attempt,
       * so it is a distinct event from the first reservation of the same stage.
       */
      await recordLedgerEvent(tx, {
        ownerId: input.ownerId,
        jobId: job.id,
        kind: "RESERVE",
        microdollars: perStage,
        stage: input.stage,
        attempt: stage.attempt + 1,
      });

      return {
        ok: true,
        jobId: updated.id,
        reservedMicrodollars: updated.reservedMicrodollars,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      // Time blocked on `FOR UPDATE` counts against the transaction timeout, and
      // Prisma's default is 5 s — short enough that a queue of retries behind
      // one another threw P2028 instead of answering.
      maxWait: 10_000,
      timeout: 20_000,
    },
  );
