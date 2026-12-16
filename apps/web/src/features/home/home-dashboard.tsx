"use client";

import {
  homeSummarySchema,
  type HomeSummary,
} from "@readalong/shared/contracts";
import { formatMicrodollars } from "@readalong/shared/limits";
import { useQuery } from "@tanstack/react-query";
import { FilePlus2, Library, Star } from "lucide-react";
import Link from "next/link";
import { apiGet } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DocumentRow } from "./document-row";
import { JobRow } from "./job-row";
import { UsageMeter } from "./usage-meter";

/**
 * The dashboard D017 describes: continue reading, recent documents, active
 * jobs, favourites and a usage summary. One request serves all of it — see
 * `homeSummarySchema` for why it is not five.
 *
 * "Continue on this device" is deliberately absent in M01. Reading progress is
 * local-only (D013) and is written by the reader, which does not exist until
 * M03; a panel that is permanently empty teaches nothing, so it arrives with
 * the thing that fills it.
 */
export const HomeDashboard = () => {
  const { data, isPending, isError, error, refetch } = useQuery<HomeSummary>({
    queryKey: ["home"],
    queryFn: ({ signal }) =>
      apiGet("/api/v1/home", homeSummarySchema, { signal }),
  });

  if (isPending) {
    return (
      <div className="space-y-6" aria-busy>
        <Skeleton className="h-9 w-56" />
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-40 lg:col-span-2" />
          <Skeleton className="h-40" />
        </div>
        <Skeleton className="h-48" />
        <span className="sr-only">Loading your dashboard</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Home</h1>
        <p className="text-muted-foreground text-sm">
          The dashboard could not be loaded. Nothing has been lost — this page
          only reads.
        </p>
        <p className="text-muted-foreground break-words font-mono text-xs">
          {error.message}
        </p>
        <Button size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const {
    recentDocuments,
    favoriteDocuments,
    activeJobs,
    usage,
    documentCount,
  } = data;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Home</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {documentCount === 0
              ? "Nothing here yet."
              : `${documentCount} document${documentCount === 1 ? "" : "s"} in your library.`}
          </p>
        </div>
        <Button asChild>
          <Link href="/app/new">
            <FilePlus2 aria-hidden />
            New reading
          </Link>
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent documents</CardTitle>
            <CardDescription>
              Most recently changed first. Editing a document marks an older
              recording as outdated without altering it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {recentDocuments.length === 0 ? (
              <EmptyLibrary />
            ) : (
              <ul className="divide-y">
                {recentDocuments.map((document) => (
                  <li key={document.id} className="py-3 first:pt-0 last:pb-0">
                    <DocumentRow document={document} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <UsageMeter usage={usage} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Active jobs</CardTitle>
          <CardDescription>
            Stages and timestamps, never a percentage — a provider task has no
            knowable progress, so none is shown.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {activeJobs.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No generation running.{" "}
              <Link href="/app/jobs" className="underline underline-offset-4">
                See every job
              </Link>
              , including the ones that need attention.
            </p>
          ) : (
            <ul className="divide-y">
              {activeJobs.map((job) => (
                <li key={job.id} className="py-3 first:pt-0 last:pb-0">
                  <JobRow job={job} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {favoriteDocuments.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Star className="size-4" aria-hidden />
              Favourites
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {favoriteDocuments.map((document) => (
                <li key={document.id} className="py-3 first:pt-0 last:pb-0">
                  <DocumentRow document={document} />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <p className="text-muted-foreground text-xs">
        Synthesis budget remaining this month:{" "}
        {formatMicrodollars(usage.synthesis.availableMicrodollars)} of{" "}
        {formatMicrodollars(usage.synthesis.capMicrodollars)}.
      </p>
    </div>
  );
};

const EmptyLibrary = () => (
  <div className="space-y-3 py-2">
    <p className="text-muted-foreground text-sm">
      No documents yet. Paste or import some text and pick a voice.
    </p>
    <div className="flex gap-2">
      <Button size="sm" asChild>
        <Link href="/app/new">
          <FilePlus2 aria-hidden />
          New reading
        </Link>
      </Button>
      <Button size="sm" variant="outline" asChild>
        <Link href="/demo">
          <Library aria-hidden />
          See a finished example
        </Link>
      </Button>
    </div>
  </div>
);
