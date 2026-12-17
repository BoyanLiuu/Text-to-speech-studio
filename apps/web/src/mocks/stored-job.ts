import type { JobSummary } from "@readalong/shared/contracts";
import { projectJob, type JobSimulation } from "@readalong/shared/generation";

/**
 * A job as the mock stores it: the facts, plus how it is simulated.
 *
 * The stored record carries no stage states at all — those are *derived* on
 * every read from `simulation.createdAtMs` and the clock. Storing them would
 * mean something had to advance them, which means a timer, which means a job
 * stops progressing when nobody is looking at it. The requirement in
 * FEATURE_ARCHITECTURE.md §1 is the opposite: "reload can derive simulated
 * state without background timers".
 *
 * `status` and `stages` are present only because the record is written through
 * `JobSummary`; both are placeholders and are always overwritten by the
 * projection. Reading them directly is a bug.
 */
export type StoredJob = JobSummary & {
  simulation: JobSimulation;
  /** The snapshot this job is synthesizing, for the cache-hit check. */
  snapshotHash: string;
  languageCode: string;
  /**
   * What one stage of this job costs, fixed at creation.
   *
   * Stored rather than derived, because `reservedMicrodollars` accumulates with
   * every retry: halving the running total charged the second retry 50% more
   * than the first for identical work, and demanded that much of the remaining
   * allowance before permitting it.
   */
  perStageMicrodollars: number;
  /**
   * What the finished recording will claim, fixed at creation.
   *
   * Needed because a job that succeeds has to materialize an `AudioVersion`,
   * and by then the text it was synthesized from may have been edited — so the
   * figures have to come from the request, not from a re-measurement.
   */
  estimatedDurationMs: number;
};

/** The job as callers should see it: projected to now. */
export const projectStoredJob = (job: StoredJob, nowMs: number): JobSummary =>
  projectJob(
    {
      id: job.id,
      documentId: job.documentId,
      documentTitle: job.documentTitle,
      audioVersionId: job.audioVersionId,
      voiceId: job.voiceId,
      reservedMicrodollars: job.reservedMicrodollars,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    },
    job.simulation,
    nowMs,
  );

/**
 * Seeded fixture jobs have no simulation, because they were written before this
 * existed and describe states directly. They are projected as themselves.
 */
export const isSimulated = (job: JobSummary): job is StoredJob =>
  "simulation" in job &&
  typeof (job as StoredJob).simulation?.createdAtMs === "number";

/** Project whatever is stored, simulated or not. */
export const projectAnyJob = (job: JobSummary, nowMs: number): JobSummary =>
  isSimulated(job) ? projectStoredJob(job, nowMs) : job;
