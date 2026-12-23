import { isTerminalJobStatus, type JobStatus } from "@readalong/shared/domain";
import { aggregateStatus } from "@readalong/shared/generation";
import { COST, periodStart } from "@readalong/shared/limits";
import { Prisma } from "../generated/prisma/client.ts";
import { toStages } from "./jobs.ts";

/**
 * What this owner has left to spend this month.
 *
 * Shared by admission and retry because both commit money and both must read
 * the figure **inside the same transaction that spends it** — two decisions each
 * reading "enough left" would commit more than the cap. The caller is expected
 * to have taken the owner's row lock first; this does not take it, because a
 * function that silently locks is worse than one that documents the requirement.
 *
 * Derived from the jobs rather than held in a counter, and windowed to the
 * calendar month the cap is named for. Both of those were bugs: a counter is a
 * second answer to "what has been reserved", and the unwindowed sum made four
 * dollars of recordings refuse every request thereafter, for good.
 */
export type OwnerBudget = {
  readonly reserved: number;
  readonly consumed: number;
  readonly available: number;
  /** Status and reservation per job, reused by the caller's own limits. */
  readonly jobs: readonly {
    readonly status: JobStatus;
    readonly reservedMicrodollars: number;
    readonly createdAt: Date;
  }[];
};

export const readOwnerBudget = async (
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<OwnerBudget> => {
  const rows = await tx.generationJob.findMany({
    // Bounded to the accounting period, which also bounds how long the owner's
    // row stays locked: an unbounded scan grows with the account's history.
    where: { ownerId, createdAt: { gte: periodStart() } },
    select: {
      reservedMicrodollars: true,
      createdAt: true,
      stages: {
        select: {
          type: true,
          state: true,
          attempt: true,
          diagnosticCode: true,
          startedAt: true,
          endedAt: true,
        },
      },
    },
  });

  const jobs = rows.map((job) => ({
    status: aggregateStatus(toStages(job.stages)),
    reservedMicrodollars: job.reservedMicrodollars,
    createdAt: job.createdAt,
  }));

  // Reserved covers everything unsettled, including a job awaiting
  // reconciliation: money is committed against it and only evidence releases it.
  const reserved = jobs
    .filter((job) => !isTerminalJobStatus(job.status))
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  /**
   * Consumed includes **FAILED**, and that was a hole.
   *
   * `reserved` excludes every terminal status and `consumed` used to count only
   * SUCCEEDED and PARTIAL, so a failed job's money left the accounting
   * altogether — directly contradicting the rule retry is built on, that "the
   * first attempt's money settled against a failure and is not reusable". A
   * provider that charged for a call which then failed was charging against
   * nothing, and repeated failures could spend without ever reducing what was
   * available.
   *
   * It is also what made the retry check wrong. A FAILED job is terminal, so its
   * reservation counted nowhere; the moment a retry put a stage back to PENDING
   * the whole running total re-entered `reserved`, and comparing only the
   * per-stage figure against `available` admitted a retry that pushed the month
   * past its cap. With failures counted here, the net change of a retry is
   * exactly one stage's worth and the comparison is right.
   *
   * CANCELLED stays out of both: nothing was spent on a call never made.
   */
  const consumed = jobs
    .filter(
      (job) =>
        job.status === "SUCCEEDED" ||
        job.status === "PARTIAL" ||
        job.status === "FAILED",
    )
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  return {
    reserved,
    consumed,
    available: COST.monthlySynthesisCapMicrodollars - reserved - consumed,
    jobs,
  };
};
