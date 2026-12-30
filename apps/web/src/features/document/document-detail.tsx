"use client";

import {
  deletionResultSchema,
  documentDetailSchema,
  documentSummarySchema,
  updateDocumentRequestSchema,
  type AudioVersion,
  type DocumentDetail as DocumentDetailDto,
} from "@readalong/shared/contracts";
import { isRunningJobStatus } from "@readalong/shared/domain";
import { POLLING } from "@readalong/shared/limits";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  Pencil,
  Star,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { JobRow } from "@/features/home/job-row";
import { apiDelete, apiGet, apiPatch } from "@/lib/api-client";
import { formatBytes, formatTimestamp } from "@/lib/format";
import { GeneratePanel } from "./generate-panel";
import { OutdatedNotice, VersionList } from "./version-list";
import { readLastVoice } from "@/features/voice/voice-panel";

/**
 * One document: its recordings, its text, and what has happened to it (D021).
 *
 * Versions is the default tab because it is what a person comes here to do —
 * play something, or make another recording. The text is a reference, and the
 * activity is a record.
 */

type Pending =
  { kind: "version"; version: AudioVersion } | { kind: "document" } | null;

export const DocumentDetail = ({ documentId }: { documentId: string }) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<Pending>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const detail = useQuery<DocumentDetailDto>({
    queryKey: ["document", documentId],
    queryFn: ({ signal }) =>
      apiGet(`/api/v1/documents/${documentId}`, documentDetailSchema, {
        signal,
      }),
    /**
     * Poll while something is generating, and stop the moment nothing is.
     *
     * Without this the page never noticed a job finishing: you generated, the
     * recording appeared nowhere, and a manual reload was the only way to see
     * it. Same rule and same interval as the jobs screen — `isRunningJobStatus`
     * rather than "not terminal", because an unresolved outcome is neither and
     * polling cannot advance it.
     */
    refetchInterval: (query) => {
      const activity = query.state.data?.activity;
      if (activity === undefined) return false;
      return activity.some((job) => isRunningJobStatus(job.status))
        ? POLLING.activeJobsIntervalMs
        : false;
    },
    // Same reason as the jobs screen: polling pauses on a hidden tab, and the
    // global 30-second `staleTime` suppressed the focus refetch that would have
    // caught up on return. See `jobs-view.tsx`.
    staleTime: 0,
  });

  const patch = useMutation({
    mutationFn: (body: { favorite?: boolean }) =>
      apiPatch(
        `/api/v1/documents/${documentId}`,
        updateDocumentRequestSchema.parse(body),
        documentSummarySchema,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  });

  /**
   * Deleting a recording, in the two phases FEATURE_ARCHITECTURE.md §4 requires.
   *
   * The first call marks it `DELETING` and the row stays listed; the second
   * confirms and releases the quota. Doing it in one step would teach the UI
   * that deletion is instant, which the real one — an S3 delete that can fail
   * and be retried — is not. The quota figure must never move before the bytes
   * actually do.
   */
  const deleteVersion = useMutation({
    mutationFn: async (version: AudioVersion) => {
      setDeletingId(version.id);
      await apiDelete(
        `/api/v1/audio-versions/${version.id}`,
        deletionResultSchema,
      );
      return apiDelete(
        `/api/v1/audio-versions/${version.id}?confirm=true`,
        deletionResultSchema,
      );
    },
    onSettled: () => {
      setDeletingId(null);
      setConfirming(null);
      void queryClient.invalidateQueries();
    },
  });

  const deleteDocument = useMutation({
    mutationFn: () =>
      apiDelete(`/api/v1/documents/${documentId}`, deletionResultSchema),
    onSuccess: () => {
      void queryClient.invalidateQueries();
      router.push("/library");
    },
    onError: () => setConfirming(null),
  });

  if (detail.isPending) {
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-48" />
        <span className="sr-only">Loading this document</span>
      </div>
    );
  }

  if (detail.isError) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">
          This document could not be opened
        </h1>
        <p className="text-muted-foreground text-sm">{detail.error.message}</p>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => void detail.refetch()}>
            Try again
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link href="/library">Back to library</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { document, currentText, versions, activity } = detail.data;
  /**
   * The jobs working on this document right now.
   *
   * Two things read it: the recording list, which says one is being made, and
   * the generate panel, which refuses to start a second in a voice already
   * running. Derived once rather than filtered twice.
   */
  const running = activity.filter((job) => isRunningJobStatus(job.status));
  const outdated = versions.filter(
    (version) => version.compatibility === "OUTDATED",
  ).length;
  const totalBytes = versions.reduce(
    (total, version) => total + version.sizeBytes,
    0,
  );

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" className="-ml-2" asChild>
        <Link href="/library">
          <ArrowLeft aria-hidden />
          Library
        </Link>
      </Button>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">
            {document.title}
          </h1>
          <p className="text-muted-foreground text-sm">
            {document.codePointCount.toLocaleString()} characters ·{" "}
            {versions.length === 0
              ? "no recordings"
              : `${versions.length} recording${versions.length === 1 ? "" : "s"}, ${formatBytes(totalBytes)}`}{" "}
            · changed {formatTimestamp(document.updatedAt)}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={patch.isPending}
            onClick={() => patch.mutate({ favorite: !document.favorite })}
          >
            <Star
              className={document.favorite ? "fill-current" : undefined}
              aria-hidden
            />
            {document.favorite ? "Favourited" : "Favourite"}
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/documents/${documentId}/edit`}>
              <Pencil aria-hidden />
              Edit text
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirming({ kind: "document" })}
          >
            <Trash2 aria-hidden />
            Delete
          </Button>
        </div>
      </div>

      {outdated > 0 ? <OutdatedNotice count={outdated} /> : null}

      {deleteVersion.isError || deleteDocument.isError ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>The deletion did not finish</AlertTitle>
          <AlertDescription>
            {/*
              Not "nothing was deleted": removal runs in two phases, and when the
              first succeeds and the second fails the recording really is marked
              for removal. Claiming otherwise told the user the opposite of what
              the refreshed list beside it then showed.
            */}
            It may have been marked for removal. The list below has been
            refreshed — a recording still shown as deleting can be deleted
            again, and nothing is freed until it is gone.
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs defaultValue="versions">
        <TabsList>
          <TabsTrigger value="versions">
            Recordings{versions.length > 0 ? ` (${versions.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="overview">Text</TabsTrigger>
          <TabsTrigger value="activity">
            Activity{activity.length > 0 ? ` (${activity.length})` : ""}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="versions" className="mt-4 space-y-4">
          <GeneratePanel
            documentId={documentId}
            currentText={currentText}
            suggestedVoiceId={versions[0]?.voiceId ?? readLastVoice()}
            runningJobs={running}
            languageCode={document.languageCodes[0] ?? null}
            busyVoiceIds={running.map((job) => job.voiceId)}
          />
          <VersionList
            versions={versions}
            deletingId={deletingId}
            generating={running.length}
            onDelete={(version) => setConfirming({ kind: "version", version })}
          />
        </TabsContent>

        <TabsContent value="overview" className="mt-4 space-y-2">
          <div className="max-h-[32rem] overflow-y-auto rounded-md border p-4">
            <p className="whitespace-pre-wrap text-sm leading-relaxed">
              {currentText}
            </p>
          </div>
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          {activity.length === 0 ? (
            <div className="rounded-md border border-dashed px-6 py-10 text-center">
              <p className="text-sm font-medium">No generation history</p>
              <p className="text-muted-foreground mt-1 text-sm">
                Nothing has been generated for this document yet.
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-md border">
              {activity.map((job) => (
                <li key={job.id} className="px-4 py-3">
                  <JobRow job={job} />
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>

      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirming?.kind === "document"
                ? "Delete this document?"
                : "Delete this recording?"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                {confirming?.kind === "document" ? (
                  <>
                    <p>
                      &ldquo;{document.title}&rdquo; and{" "}
                      {versions.length === 0
                        ? "its text"
                        : `all ${versions.length} of its recordings`}{" "}
                      will be removed. This cannot be undone.
                    </p>
                    <p>
                      The record of what was spent generating them is kept —
                      deleting a recording does not refund it.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      The {confirming?.version.voiceId} recording will be
                      removed. The document and its text stay as they are.
                    </p>
                    <p>
                      Storage is freed only once the removal is confirmed, so
                      the figure on the usage page may lag by a moment.
                    </p>
                  </>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={deleteVersion.isPending || deleteDocument.isPending}
              onClick={() => {
                if (confirming === null) return;
                if (confirming.kind === "document") deleteDocument.mutate();
                else deleteVersion.mutate(confirming.version);
              }}
            >
              {deleteVersion.isPending || deleteDocument.isPending ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <Trash2 aria-hidden />
              )}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
