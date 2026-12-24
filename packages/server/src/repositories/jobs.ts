import type { JobStage, JobSummary } from "@readalong/shared/contracts";
import {
  isTerminalJobStatus,
  isTerminalStageState,
  STAGE_STATES,
} from "@readalong/shared/domain";
import { aggregateStatus } from "@readalong/shared/generation";
import { prisma } from "../database/index.ts";

/**
 * Reading jobs back.
 *
 * `status` is aggregated here rather than stored, by the one rule in
 * `packages/shared`: a column would have to be rewritten by every stage
 * transition, and a missed write would leave a job claiming an outcome its own
 * stages contradict.
 */

/**
 * Stages in a stable order, so two reads of one job never differ.
 *
 * Exported because admission needs the same conversion to aggregate a status,
 * and had a verbatim copy of it — the same six fields and the same two casts, in
 * the file whose own docblock argues against a second definition of what a job's
 * status means. This is the shape that definition consumes.
 */
export const toStages = (
  stages: {
    type: string;
    state: string;
    attempt: number;
    diagnosticCode: string | null;
    startedAt: Date | null;
    endedAt: Date | null;
  }[],
): JobStage[] =>
  [...stages]
    .sort((a, b) => a.type.localeCompare(b.type))
    .map((stage) => ({
      type: stage.type as JobStage["type"],
      state: stage.state as JobStage["state"],
      attempt: stage.attempt,
      diagnosticCode: stage.diagnosticCode,
      startedAt: stage.startedAt?.toISOString() ?? null,
      endedAt: stage.endedAt?.toISOString() ?? null,
    }));

/** The three stage states nothing advances from. Derived, not typed out. */
const TERMINAL_STAGE_STATES = STAGE_STATES.filter(isTerminalStageState);

const SELECTION = {
  id: true,
  documentId: true,
  audioVersionId: true,
  voiceId: true,
  reservedMicrodollars: true,
  createdAt: true,
  updatedAt: true,
  document: { select: { title: true } },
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
} as const;

type JobRow = {
  id: string;
  documentId: string;
  audioVersionId: string | null;
  voiceId: string;
  reservedMicrodollars: number;
  createdAt: Date;
  updatedAt: Date;
  document: { title: string };
  stages: Parameters<typeof toStages>[0];
};

const toSummary = (job: JobRow): JobSummary => {
  const stages = toStages(job.stages);
  return {
    id: job.id,
    documentId: job.documentId,
    // Joined rather than denormalised onto the job: a renamed document would
    // otherwise leave every one of its jobs showing the old title.
    documentTitle: job.document.title,
    audioVersionId: job.audioVersionId,
    status: aggregateStatus(stages),
    stages,
    voiceId: job.voiceId,
    reservedMicrodollars: job.reservedMicrodollars,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
};

/** One job, owner-scoped. `null` when it is not this caller's. */
export const findJobSummary = async (
  ownerId: string,
  jobId: string,
): Promise<JobSummary | null> => {
  const job = await prisma.generationJob.findFirst({
    where: { id: jobId, ownerId },
    select: SELECTION,
  });
  return job === null ? null : toSummary(job);
};

/** A document's jobs, newest first — the `activity` the detail route needs. */
export const listJobsForDocument = async (
  ownerId: string,
  documentId: string,
): Promise<JobSummary[]> => {
  const jobs = await prisma.generationJob.findMany({
    where: { ownerId, documentId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: SELECTION,
  });
  return jobs.map(toSummary);
};

/**
 * The jobs the dashboard counts as in flight.
 *
 * Narrowed in SQL and decided in `packages/shared`. The `where` is deliberately a
 * **superset**: any job with a stage that has not settled into one of the three
 * terminal stage states. `aggregateStatus` then says what the job's status
 * actually is and `isTerminalJobStatus` drops what does not belong — the only
 * over-selection is a job holding both an unsettled stage and a cancelled one,
 * which aggregates to `CANCELLED`.
 *
 * Writing the aggregation rule as a SQL `CASE` instead would be a second
 * definition of what a job's status means, in the file whose docblock argues
 * against storing one. The superset is cheap and the rule stays in one place.
 */
export const listActiveJobs = async (
  ownerId: string,
): Promise<JobSummary[]> => {
  const rows = await prisma.generationJob.findMany({
    where: {
      ownerId,
      stages: {
        some: { state: { notIn: TERMINAL_STAGE_STATES } },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    select: SELECTION,
  });

  return rows.map(toSummary).filter((job) => !isTerminalJobStatus(job.status));
};

/**
 * The newest jobs by last change, for the usage page's ledger.
 *
 * Ordered by `updatedAt` rather than `createdAt`, which is what makes `limit`
 * safe: every ledger entry is dated either a job's `createdAt` or its
 * `updatedAt`, and `updatedAt` is never the earlier of the two — so a job
 * outside the top `n` by `updatedAt` cannot own an entry newer than one the top
 * `n` already supply, and each of those contributes at least its `reserved`
 * entry. Asking for `n` jobs therefore yields the true newest `n` entries.
 */
export const listRecentJobs = async (
  ownerId: string,
  limit: number,
): Promise<JobSummary[]> => {
  const rows = await prisma.generationJob.findMany({
    where: { ownerId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: limit,
    select: SELECTION,
  });
  return rows.map(toSummary);
};

/**
 * A page of this owner's jobs, newest first.
 *
 * The dashboard's list. Offset paging with the id as tie-break, like the
 * library: two jobs created in the same millisecond must not swap places between
 * requests, or one appears on two pages and another on none.
 */
export const listJobs = async (
  ownerId: string,
  offset: number,
  limit: number,
): Promise<{ items: JobSummary[]; total: number }> => {
  const [rows, total] = await Promise.all([
    prisma.generationJob.findMany({
      where: { ownerId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: offset,
      take: limit,
      select: SELECTION,
    }),
    prisma.generationJob.count({ where: { ownerId } }),
  ]);

  return { items: rows.map(toSummary), total };
};
