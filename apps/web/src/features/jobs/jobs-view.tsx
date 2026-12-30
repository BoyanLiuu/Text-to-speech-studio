"use client";

import {
  jobListSchema,
  jobSummarySchema,
  retryStageRequestSchema,
  type JobList,
  type JobStage,
  type JobSummary,
} from "@readalong/shared/contracts";
import { isRunningJobStatus, type StageType } from "@readalong/shared/domain";
import { POLLING, formatMicrodollars } from "@readalong/shared/limits";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FilePlus2, HelpCircle, RotateCcw } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { JobRow } from "@/features/home/job-row";
import { ApiRequestError, apiGet, apiPost } from "@/lib/api-client";

/**
 * The jobs dashboard (D022): what is running, what finished, and what needs
 * attention.
 *
 * Three rules this screen exists to honour, all from USER_FLOWS.md §3:
 *
 *  - **No fabricated progress.** No percentage, no estimate. A provider task
 *    reports neither, and showing one teaches the reader to trust a number the
 *    system does not have. Stages and timestamps instead.
 *  - **Retry only from a confirmed failure.** A stage whose outcome is unknown
 *    offers nothing, and the reason is stated rather than left as a greyed-out
 *    button.
 *  - **Polling stops.** Batched every five seconds while something is running,
 *    paused when the tab is hidden, and stopped entirely once nothing is —
 *    a dashboard that polls forever is a dashboard that costs something to
 *    leave open. "Running" is `isRunningJobStatus`, not "not terminal": an
 *    unresolved outcome is neither, and polling cannot advance it.
 *
 * The three sections are a partition, not three filters. A job that appeared
 * under both Running and Needs attention would be counted twice in the header
 * and offered two sets of actions.
 */

const needsAttention = (job: JobSummary): boolean =>
  job.status === "NEEDS_RECONCILIATION" ||
  job.status === "FAILED" ||
  job.status === "PARTIAL";

export const JobsView = () => {
  const queryClient = useQueryClient();

  const jobs = useQuery<JobList>({
    queryKey: ["jobs"],
    queryFn: ({ signal }) =>
      apiGet("/api/v1/jobs?limit=50", jobListSchema, { signal }),
    /**
     * One request for every active job, every five seconds — D022's "batched
     * conditional polling", not a request per job.
     *
     * The interval is a function of the data: once nothing is running it
     * returns `false` and polling stops. `refetchIntervalInBackground` is left
     * at its default of `false`, which is what pauses it on a hidden tab.
     */
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data === undefined) return POLLING.activeJobsIntervalMs;
      const active = data.items.some((job) => isRunningJobStatus(job.status));
      return active ? POLLING.activeJobsIntervalMs : false;
    },
    /**
     * Refetch the moment this tab is looked at again.
     *
     * The global `staleTime` is 30 seconds and `refetchOnWindowFocus` only
     * refetches a **stale** query — so with polling paused on a hidden tab, a job
     * that finished while you were elsewhere was still shown as running when you
     * came back, and stayed that way until the resumed five-second interval
     * fired. The page says "this page updates itself"; this is what makes
     * returning to it honest.
     *
     * Zero rather than a small number: there is no such thing as a usefully
     * fresh list of running jobs, and the interval above is what bounds the
     * request rate while the tab is open.
     */
    staleTime: 0,
  });

  const retry = useMutation({
    mutationFn: ({ jobId, stage }: { jobId: string; stage: StageType }) =>
      apiPost(
        `/api/v1/jobs/${jobId}/retry`,
        retryStageRequestSchema.parse({ stage }),
        jobSummarySchema,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  });

  /**
   * A refused retry has to say so somewhere.
   *
   * The server can answer 409 — `QUOTA_EXCEEDED` once the allowance is spent,
   * or `RETRY_NOT_ELIGIBLE` if the stage settled differently between the render
   * and the click. With no error path the spinner simply stopped, the row did
   * not change, and nothing appeared: the user is left to conclude the button
   * is broken.
   */
  const refused = retry.error instanceof ApiRequestError ? retry.error : null;

  if (jobs.isPending) {
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-32" />
        <span className="sr-only">Loading your generations</span>
      </div>
    );
  }

  if (jobs.isError) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Jobs</h1>
        <p className="text-muted-foreground text-sm">
          The job list could not be loaded. Anything running is unaffected —
          this page only reads.
        </p>
        <Button size="sm" onClick={() => void jobs.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const all = jobs.data.items;
  const active = all.filter((job) => isRunningJobStatus(job.status));
  const attention = all.filter(needsAttention);
  const done = all.filter(
    (job) => job.status === "SUCCEEDED" || job.status === "CANCELLED",
  );

  /**
   * Nothing at all is one empty state, not four.
   *
   * The three sections are a partition, so an account with no generations said
   * "Nothing is running", then "Nothing is being generated", "Nothing needs
   * attention" and "Nothing has finished yet" — four negatives down the page,
   * none of them telling a first-time user what to do instead. The per-section
   * messages are kept for an account that HAS jobs, where "Nothing needs
   * attention" is reassurance rather than noise.
   */
  if (all.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Jobs</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Generations appear here while they run, and stay until you delete
            the recording.
          </p>
        </div>

        <div className="rounded-md border border-dashed px-6 py-10 text-center">
          <p className="text-sm font-medium">No generations yet</p>
          <p className="text-muted-foreground mt-1 text-sm">
            Pick a reading and a voice, and this page will track it.
          </p>
          <Button size="sm" className="mt-3" asChild>
            <Link href="/new">
              <FilePlus2 aria-hidden />
              New reading
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Jobs</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {active.length === 0
            ? "Nothing is running."
            : `${active.length} running. This page updates itself; you can leave it.`}
        </p>
      </div>

      {refused === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>That retry was not started</AlertTitle>
          <AlertDescription>{refused.message}</AlertDescription>
        </Alert>
      )}

      <Section
        title="Running"
        empty="Nothing is being generated."
        jobs={active}
        onRetry={retry.mutate}
        retryingId={retry.isPending ? retry.variables?.jobId : undefined}
      />

      <Section
        title="Needs attention"
        empty="Nothing needs attention."
        jobs={attention}
        onRetry={retry.mutate}
        retryingId={retry.isPending ? retry.variables?.jobId : undefined}
      />

      <Section
        title="Finished"
        empty="Nothing has finished yet."
        jobs={done}
        onRetry={retry.mutate}
        retryingId={undefined}
      />
    </div>
  );
};

const Section = ({
  title,
  empty,
  jobs,
  onRetry,
  retryingId,
}: {
  title: string;
  empty: string;
  jobs: JobSummary[];
  onRetry: (input: { jobId: string; stage: StageType }) => void;
  retryingId: string | undefined;
}) => (
  <section className="space-y-3">
    <h2 className="text-sm font-semibold tracking-tight">
      {title}
      {jobs.length > 0 ? (
        <span className="text-muted-foreground font-normal">
          {" "}
          ({jobs.length})
        </span>
      ) : null}
    </h2>

    {jobs.length === 0 ? (
      <p className="text-muted-foreground text-sm">{empty}</p>
    ) : (
      <ul className="divide-y rounded-md border">
        {jobs.map((job) => (
          <li key={job.id} className="space-y-3 px-4 py-3">
            <JobRow job={job} />
            <JobActions
              job={job}
              onRetry={onRetry}
              retrying={retryingId === job.id}
            />
          </li>
        ))}
      </ul>
    )}
  </section>
);

const JobActions = ({
  job,
  onRetry,
  retrying,
}: {
  job: JobSummary;
  onRetry: (input: { jobId: string; stage: StageType }) => void;
  retrying: boolean;
}) => {
  const unresolved = job.stages.filter(
    (stage) => stage.state === "NEEDS_RECONCILIATION",
  );
  const retryable = job.stages.filter((stage) => stage.state === "FAILED");

  if (unresolved.length > 0) {
    // Explained, not greyed out. "Why can I not retry this" is the question a
    // disabled button provokes and does not answer, and the answer here is a
    // reason to be glad of rather than an apology.
    return (
      <Alert>
        <HelpCircle aria-hidden />
        <AlertTitle>Waiting to find out what happened</AlertTitle>
        <AlertDescription className="space-y-1.5">
          <p>
            A request was sent to the provider and the reply never arrived, so
            it is not known whether the work was done — or charged for.
          </p>
          <p>
            Retrying could pay for the same synthesis twice, so nothing is
            offered until the outcome is established.{" "}
            {formatMicrodollars(job.reservedMicrodollars)} stays reserved
            meanwhile.
          </p>
        </AlertDescription>
      </Alert>
    );
  }

  if (retryable.length === 0) {
    if (job.status === "PARTIAL") {
      return (
        <p className="text-muted-foreground text-xs">
          Part of this succeeded and is usable as it is.
        </p>
      );
    }
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {retryable.map((stage) => (
        <Button
          key={stage.type}
          variant="outline"
          size="sm"
          disabled={retrying}
          onClick={() => onRetry({ jobId: job.id, stage: stage.type })}
        >
          <RotateCcw aria-hidden />
          Retry {stage.type === "AUDIO" ? "the audio" : "the word timings"}
        </Button>
      ))}
      <p className="text-muted-foreground text-xs">
        {retryable.length === job.stages.length
          ? "This failed definitely, so it is safe to try again."
          : "Only the failed stage is re-run; the one that succeeded is reused."}
      </p>
    </div>
  );
};

/** Shown on a job whose document has since been deleted. */
export const OrphanNotice = ({ stage }: { stage: JobStage }) => (
  <p className="text-muted-foreground flex gap-1.5 text-xs">
    <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
    {stage.diagnosticCode ?? "No diagnostic code"}
  </p>
);

export const JobsEmptyHint = () => (
  <p className="text-muted-foreground text-sm">
    Generations appear here.{" "}
    <Link href="/new" className="underline underline-offset-4">
      Start one
    </Link>
    .
  </p>
);
