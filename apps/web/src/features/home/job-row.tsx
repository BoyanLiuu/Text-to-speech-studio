import type { JobStage, JobSummary } from "@readalong/shared/contracts";
import type { JobStatus } from "@readalong/shared/domain";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatTimestamp } from "@/lib/format";

/**
 * One job in a list: its stages and their timestamps.
 *
 * There is no progress bar and no estimate, and that is a product decision
 * rather than an omission — USER_FLOWS.md §3 forbids fabricating either,
 * because a Polly task reports no progress and inventing one trains the user to
 * trust a number the system does not have.
 */

const STATUS_LABEL: Record<JobStatus, string> = {
  QUEUED: "Queued",
  PROCESSING: "Processing",
  SUCCEEDED: "Done",
  PARTIAL: "Partly done",
  FAILED: "Failed",
  NEEDS_RECONCILIATION: "Outcome unknown",
  CANCELLED: "Cancelled",
};

const STATUS_VARIANT: Record<
  JobStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  QUEUED: "outline",
  PROCESSING: "secondary",
  SUCCEEDED: "default",
  PARTIAL: "secondary",
  FAILED: "destructive",
  // Not destructive: an unknown outcome is not a failure, and colouring it like
  // one invites a retry that could pay twice.
  NEEDS_RECONCILIATION: "outline",
  CANCELLED: "outline",
};

const STAGE_LABEL: Record<JobStage["state"], string> = {
  PENDING: "queued",
  SUBMITTING: "submitting",
  WAITING_PROVIDER: "waiting on provider",
  VALIDATING: "validating",
  SUCCEEDED: "done",
  FAILED: "failed",
  NEEDS_RECONCILIATION: "unknown",
  CANCELLED: "cancelled",
};

/**
 * Where a job's title leads.
 *
 * It used to be `/jobs?job=<id>`, a query nothing reads — so clicking a finished
 * job went to the page you were already on and did nothing. The useful
 * destination depends on what the job produced:
 *
 *  - a recording that exists, and a job that succeeded → the reader, which is
 *    what you wanted the generation for;
 *  - anything else → the document, where the recordings, the text and the
 *    activity are. A failed or running job has no reader to open, and sending
 *    someone to one that cannot play is worse than sending them nowhere.
 */
const destinationOf = (job: JobSummary): string =>
  job.audioVersionId !== null && job.status === "SUCCEEDED"
    ? `/read/${job.audioVersionId}`
    : `/documents/${job.documentId}`;

export const JobRow = ({ job }: { job: JobSummary }) => (
  <div className="flex items-start justify-between gap-4">
    <div className="min-w-0 space-y-1">
      <Link
        href={destinationOf(job)}
        className="block truncate text-sm font-medium underline-offset-4 hover:underline"
      >
        {job.documentTitle}
      </Link>
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-xs">
        <span>{job.voiceId}</span>
        {job.stages.map((stage) => (
          <span key={stage.type}>
            {stage.type === "AUDIO" ? "Audio" : "Timing"}:{" "}
            {STAGE_LABEL[stage.state]}
            {stage.diagnosticCode === null ? "" : ` (${stage.diagnosticCode})`}
          </span>
        ))}
        <span>updated {formatTimestamp(job.updatedAt)}</span>
      </div>
    </div>
    <Badge
      variant={STATUS_VARIANT[job.status]}
      className="shrink-0 text-[10px]"
    >
      {STATUS_LABEL[job.status]}
    </Badge>
  </div>
);
