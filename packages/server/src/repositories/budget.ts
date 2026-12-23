import {
  isTerminalJobStatus,
  type JobStatus,
  type StageState,
} from "@readalong/shared/domain";
import { aggregateStatusOfStates } from "@readalong/shared/generation";
import type { UsageSummary } from "@readalong/shared/contracts";
import {
  COST,
  RATE,
  accountingPeriod,
  periodStart,
  startOfUtcDay,
} from "@readalong/shared/limits";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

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
      // `state` alone. `aggregateStatus` reads nothing else, and this query runs
      // on every estimate — one per typing pause from the editor — so the other
      // five columns were bytes fetched to be discarded, against a pooler this
      // workspace shares fifteen clients across.
      stages: { select: { state: true } },
    },
  });

  const jobs = rows.map((job) => ({
    // `aggregateStatus` reads only `state`, so the rest of `JobStage` is not
    // fetched. Spelled out here rather than hidden behind `toStages`, which
    // exists to build the shape the *API* returns and would need the columns.
    // The states only. Nothing is invented to satisfy a parameter: an earlier
    // version filled in `type: "AUDIO"` for every stage, which was correct only
    // while the rule kept ignoring it.
    status: aggregateStatusOfStates(
      job.stages.map((stage) => stage.state as StageState),
    ),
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

/**
 * The budget outside a transaction, for routes that only report it.
 *
 * `readOwnerBudget` requires the caller to hold the owner's row lock, because
 * admission and retry *spend* against the figure and a stale read there commits
 * money twice. Reporting it has no such requirement: the estimate and the usage
 * page show a number that is true when read and may be stale a moment later,
 * which is what any figure on a dashboard is.
 *
 * Named differently rather than taking a flag, so the two uses cannot be
 * confused at a call site.
 */
export const reportOwnerBudget = (ownerId: string): Promise<OwnerBudget> =>
  readOwnerBudget(prisma, ownerId);

/**
 * The usage summary, as the page shows it.
 *
 * Money from the same budget admission spends against, so the two cannot
 * disagree — that was the point of making `readOwnerBudget` one function.
 * Storage is **summed from the recordings themselves**, each of which carries
 * the bytes it occupies: earlier versions of this derived from the newest
 * recording's duration (under-reporting every older one) and then from a table
 * keyed by document (which never moved when one recording of two was deleted).
 * Counting the things that take up space is the only version of this that stays
 * true.
 *
 * `reservedBytes` is zero and will not be for long: §4 reserves storage against
 * a job in flight from M06, when a worker produces bytes to reserve for.
 */
export const readUsageSummary = async (
  ownerId: string,
): Promise<UsageSummary> => {
  const [budget, versions, startedToday] = await Promise.all([
    reportOwnerBudget(ownerId),
    prisma.audioVersion.aggregate({
      // `deleting: false`, matching what `deleteDocument` reports as released.
      // Without it the two server figures disagreed from M09 onwards: a delete
      // response would exclude a version still being removed while the next
      // usage read counted it freed, so the quota showed space S3 may still be
      // holding.
      //
      // A version mid-release is then counted by neither, which is a real gap
      // and not one this slice can close: knowing that bytes are committed but
      // not yet released is what §7's usage ledger is for, and it arrives with
      // settlement at M06.
      where: { deleting: false, document: { ownerId, deletedAt: null } },
      _sum: { sizeBytes: true },
    }),
    prisma.generationJob.count({
      where: { ownerId, createdAt: { gte: startOfUtcDay() } },
    }),
  ]);

  return {
    period: accountingPeriod(),
    synthesis: {
      capMicrodollars: COST.monthlySynthesisCapMicrodollars,
      consumedMicrodollars: budget.consumed,
      reservedMicrodollars: budget.reserved,
      // Never negative on the wire: the schema forbids it, and a cap already
      // exceeded is a real state — the figure is clamped and the overspend shows
      // as consumed exceeding the cap rather than as a negative remainder.
      availableMicrodollars: Math.max(0, budget.available),
    },
    storage: {
      quotaBytes: COST.storageQuotaBytes,
      usedBytes: versions._sum.sizeBytes ?? 0,
      reservedBytes: 0,
    },
    jobsToday: { used: startedToday, limit: RATE.jobsPerUserPerDay },
  };
};
