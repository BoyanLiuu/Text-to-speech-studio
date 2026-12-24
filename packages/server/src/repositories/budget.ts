import {
  isRunningJobStatus,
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
 * What is left to spend this month — **across every account, not this one**.
 *
 * `COST.monthlySynthesisCapMicrodollars` is four dollars of real Polly billing,
 * and ARCHITECTURE.md §10 calls it the *authoritative global* cap. Until M06 it
 * was enforced per owner by this function and displayed per owner by the usage
 * page, so N allowlisted accounts could commit N × $4: the figure bounded a
 * user, and the thing it exists to bound is a bill.
 *
 * Shared by admission and retry because both commit money and both must read
 * the figure **inside the same transaction that spends it** — two decisions each
 * reading "enough left" would commit more than the cap. Two *different owners*
 * doing that is why the owner row lock is not sufficient on its own and callers
 * take `withGlobalQuotaLock` first; this takes neither, because a function that
 * silently locks is worse than one that documents the requirement.
 *
 * Derived from the jobs rather than held in a counter, and windowed to the
 * calendar month the cap is named for. Both of those were bugs: a counter is a
 * second answer to "what has been reserved", and the unwindowed sum made four
 * dollars of recordings refuse every request thereafter, for good.
 *
 * ### One read, not two
 *
 * Every caller needs the global money *and* one owner's jobs — admission checks
 * at-once and daily limits per user and the budget globally. Reading those
 * separately is two answers to "what has been reserved" again, in the file whose
 * whole argument is that there should be one, so the jobs come back tagged with
 * their owner and `jobsOf` slices them. The period bound keeps it small: four
 * dollars at the planning rate is a few hundred rows a month, for everybody.
 */
export type BudgetJobs = readonly {
  readonly ownerId: string;
  readonly status: JobStatus;
  readonly reservedMicrodollars: number;
  readonly createdAt: Date;
}[];

export type Budget = {
  readonly reserved: number;
  readonly consumed: number;
  readonly available: number;
  /**
   * **Every account's** jobs this period, which is why it is not called `jobs`.
   *
   * Reading this where one owner's jobs were meant is a per-user limit silently
   * applied across the product, and it is not hypothetical: the retry path got
   * exactly that wrong while this slice was being written, because
   * `budget.jobs.filter(isRunningJobStatus)` kept compiling and kept reading
   * like "my running jobs". The name is the guard. Use `jobsOf` for one owner.
   */
  readonly allJobs: BudgetJobs;
};

/** One owner's jobs out of the global set, for the per-user limits. */
export const jobsOf = (budget: Budget, ownerId: string): BudgetJobs =>
  budget.allJobs.filter((job) => job.ownerId === ownerId);

/**
 * How many of these jobs are working.
 *
 * Both limits count the same way — running, not unfinished — so a job awaiting
 * reconciliation occupies no slot, per account or globally. Four call sites had
 * the filter written out, and the one that matters is the global one: a copy
 * that drifted to "not terminal" would let a single ambiguous outcome disable
 * generation for everybody.
 */
export const runningCount = (jobs: BudgetJobs): number =>
  jobs.filter((job) => isRunningJobStatus(job.status)).length;

export const readBudget = async (
  tx: Prisma.TransactionClient,
): Promise<Budget> => {
  const rows = await tx.generationJob.findMany({
    // Bounded to the accounting period, which also bounds how long the locks
    // above stay held: an unbounded scan grows with the product's history.
    where: { createdAt: { gte: periodStart() } },
    select: {
      ownerId: true,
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
    ownerId: job.ownerId,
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
    allJobs: jobs,
  };
};

/**
 * The budget outside a transaction, for routes that only report it.
 *
 * `readBudget` requires the caller to hold both locks, because admission and
 * retry *spend* against the figure and a stale read there commits money twice.
 * Reporting it has no such requirement: the estimate and the usage page show a
 * number that is true when read and may be stale a moment later, which is what
 * any figure on a dashboard is.
 *
 * Named differently rather than taking a flag, so the two uses cannot be
 * confused at a call site.
 */
export const reportBudget = (): Promise<Budget> => readBudget(prisma);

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
    reportBudget(),
    prisma.audioVersion.aggregate({
      // EVERY version that still exists, including ones marked `deleting`.
      //
      // §4 releases the quota only once removal is confirmed, so a marked
      // version still occupies its bytes — and the mock counts them for the same
      // reason. A previous attempt at this added `deleting: false` to match what
      // `deleteDocument` reports as released, which inverted the rule: the quota
      // showed space freed at the moment of marking, before anything had been
      // removed.
      //
      // And every *account's*, not this one's. The gigabyte is one S3 bucket
      // (ARCHITECTURE.md §10 allocates "$1; 1 GB private quota"), so scoping
      // this to the owner reported a quota that nothing enforced and would have
      // let N accounts fill N gigabytes. The per-document breakdown on
      // `/usage/detail` stays the owner's — "what do I delete" is a question
      // only about your own recordings — and the page accounts for the
      // difference rather than showing two totals that disagree.
      where: { document: { deletedAt: null } },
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
