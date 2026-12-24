"use client";

import {
  deletionResultSchema,
  usageDetailSchema,
  type DocumentStorageEntry,
  type UsageDetail,
} from "@readalong/shared/contracts";
import { formatMicrodollars } from "@readalong/shared/limits";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info, Loader2, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiRequestError, apiDelete, apiGet } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";

/**
 * Usage: synthesis allowance, storage, and what to delete.
 *
 * D023 fixes the scope: *can I generate right now, and if not what do I delete*.
 * Not what was spent in October. So there is no chart and no date range —
 * historical analytics would be a different page answering a question nobody has
 * yet, and this one has to be right about four numbers first.
 *
 * Those four numbers have been wrong three separate ways in this project, every
 * time because something was counted from a summary rather than from the records
 * that occupy the space. This page is the first screen that shows them directly
 * rather than letting them surface through a refusal message.
 */

/**
 * A proportion as a percentage, clamped.
 *
 * A whole of zero reads as *fully consumed*, not as empty — the decision
 * `usage-meter` already made and explains: a cap of zero is how generation gets
 * switched off, and showing headroom on the one screen that answers "can I
 * generate right now" would be the worst place to disagree.
 */
/**
 * Documents per page in the storage list.
 *
 * Ten, because the list is ordered largest-first and the answer to "what is
 * taking the space" is almost always near the top — a longer page would mostly
 * be scrolling past things that do not matter.
 */
const STORAGE_PAGE_SIZE = 10;

const percent = (part: number, whole: number): number =>
  whole <= 0 ? 100 : Math.min(100, Math.round((part / whole) * 100));

export const UsageView = () => {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  /**
   * Which page of the storage list is shown.
   *
   * Paged in the browser rather than on the server: the breakdown arrives whole
   * in one response — it has to, because the totals above it are sums over all
   * of it — so asking for a page would mean a second request for data already in
   * hand.
   */
  const [storagePage, setStoragePage] = useState(0);

  const detail = useQuery<UsageDetail>({
    queryKey: ["usage-detail"],
    queryFn: ({ signal }) =>
      apiGet("/api/v1/usage/detail", usageDetailSchema, { signal }),
  });

  /**
   * Delete every outdated recording of one document.
   *
   * Two calls per recording, because §4's removal is two-phase: mark, then
   * confirm. Sequential rather than parallel — the quota is released on
   * confirmation and a burst of concurrent deletes would have the second read a
   * figure the first has not finished changing.
   */
  const cleanup = useMutation({
    mutationFn: async (versionIds: readonly string[]) => {
      for (const id of versionIds) {
        // `apiDelete`, not bare `fetch`. `fetch` rejects only on a network
        // failure, so a 404 — a recording already removed in another tab —
        // resolved normally, the loop carried on, `onSuccess` fired and the page
        // reported a cleanup that had freed nothing. The "did not finish" alert
        // below was unreachable, because only `apiDelete` throws
        // `ApiRequestError`.
        await apiDelete(`/api/v1/audio-versions/${id}`, deletionResultSchema);
        await apiDelete(
          `/api/v1/audio-versions/${id}?confirm=true`,
          deletionResultSchema,
        );
      }
    },
    /**
     * `onSettled`, not `onSuccess` — the same choice `document-detail` makes.
     *
     * A batch that fails partway has already deleted something. Refetching only
     * on success left the page listing recordings that were gone and offering
     * their bytes, and pressing the offer again re-sent the first id, hit its
     * 404 immediately and never reached the untouched ones. The row was
     * unrecoverable without a manual reload.
     */
    onSettled: async () => {
      setConfirming(null);
      // Returned, not fired and forgotten. `void` let `isPending` go false
      // before the refetch landed, leaving the stale "Free X" button over ids
      // that had just been deleted — press it and the 404 reports a failure
      // after a cleanup that fully succeeded.
      await queryClient.invalidateQueries();
    },
  });

  if (detail.isPending) {
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-40" />
        <span className="sr-only">Loading your usage</span>
      </div>
    );
  }

  if (detail.isError || detail.data === undefined) {
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Usage</h1>
        <p className="text-muted-foreground text-sm">
          These figures could not be loaded. Nothing has changed — this page
          only reads.
        </p>
        <Button size="sm" onClick={() => void detail.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const { summary, storage, ledger } = detail.data;

  const pageCount = Math.max(
    1,
    Math.ceil(storage.documents.length / STORAGE_PAGE_SIZE),
  );
  // Clamped rather than reset: deleting the last document on page three should
  // land on page two, not throw the reader back to the start of the list.
  const page = Math.min(storagePage, pageCount - 1);
  const pageStart = page * STORAGE_PAGE_SIZE;
  const visibleDocuments = storage.documents.slice(
    pageStart,
    pageStart + STORAGE_PAGE_SIZE,
  );
  /**
   * The shared meter minus this account's recordings.
   *
   * `summary.storage.usedBytes` is the whole gigabyte across every allowlisted
   * account, because that is what admission enforces; `storage.totalBytes` is
   * this account's own, because "what do I delete" is only ever about your own
   * recordings. Clamped at zero: the two come from separate queries a moment
   * apart, and a recording deleted between them would otherwise render a
   * negative remainder.
   */
  const othersBytes = Math.max(
    0,
    summary.storage.usedBytes - storage.totalBytes,
  );
  /**
   * Any failure, not only a refusal the API envelope describes.
   *
   * It used to read `instanceof ApiRequestError`, so a contract error or a
   * dropped connection left the spinner gone, the prompt open and no message —
   * after a destructive batch that may already have removed something. That is
   * the silent abandonment the `apiDelete` change above was made to close.
   */
  const refusalReason =
    cleanup.error === null
      ? null
      : cleanup.error instanceof ApiRequestError
        ? cleanup.error.message
        : "Something went wrong partway through. Some recordings may already have been removed — the figures above have been re-read.";

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Usage</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {summary.period} · what is left, and what is holding space.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Synthesis</h2>
        <p className="text-muted-foreground text-sm">
          One allowance, shared with everyone on the allowlist. A generation is
          refused when the shared pot is empty, whatever this account has spent.
        </p>
        <Meter
          label="Spent and committed this month, across every account"
          used={
            summary.synthesis.consumedMicrodollars +
            summary.synthesis.reservedMicrodollars
          }
          total={summary.synthesis.capMicrodollars}
          format={formatMicrodollars}
        />
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Figure
            term="Consumed"
            value={formatMicrodollars(summary.synthesis.consumedMicrodollars)}
            hint="Work that happened and is billed."
          />
          <Figure
            term="Reserved"
            value={formatMicrodollars(summary.synthesis.reservedMicrodollars)}
            hint="Committed against work in flight or unresolved."
          />
          <Figure
            term="Available"
            value={formatMicrodollars(summary.synthesis.availableMicrodollars)}
            hint="What a new generation can draw on."
          />
          <Figure
            term="Generations today"
            value={`${summary.jobsToday.used} of ${summary.jobsToday.limit}`}
            hint="A daily count, separate from the monthly allowance."
          />
        </dl>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Storage</h2>
        <Meter
          label="Used across every account"
          used={summary.storage.usedBytes}
          total={summary.storage.quotaBytes}
          format={formatBytes}
        />

        {/*
          The meter above is the shared gigabyte; the breakdown below is this
          account's recordings. Without this line the two disagree on screen and
          a reader concludes the page is broken — the same self-contradiction the
          orphan figures exist to prevent, one scope up. Shown only when there is
          a difference to explain.
        */}
        {othersBytes > 0 ? (
          <p className="text-muted-foreground text-sm">
            {formatBytes(othersBytes)} of that belongs to other accounts. The
            breakdown below is yours.
          </p>
        ) : null}

        {storage.orphanedVersionIds.length > 0 ? (
          <Alert>
            <AlertTriangle aria-hidden />
            <AlertTitle>
              {storage.orphanedVersionIds.length}{" "}
              {storage.orphanedVersionIds.length === 1
                ? "recording belongs"
                : "recordings belong"}{" "}
              to a document that is gone
              {storage.orphanedBytes > 0
                ? ` (${formatBytes(storage.orphanedBytes)})`
                : ""}
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>
                They occupy space and cannot be reached from the library, so
                this is the only place they can be removed.
              </span>
              {confirming === "orphans" ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={cleanup.isPending}
                    onClick={() => cleanup.mutate(storage.reclaimableOrphanIds)}
                  >
                    <Trash2 aria-hidden />
                    Delete {storage.reclaimableOrphanIds.length} permanently
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={cleanup.isPending}
                    onClick={() => setConfirming(null)}
                  >
                    Not now
                  </Button>
                  {cleanup.isPending ? (
                    <span className="text-muted-foreground flex items-center gap-2 text-xs">
                      <Loader2 className="size-3 animate-spin" aria-hidden />
                      Removing — two requests each, so this takes a moment
                    </span>
                  ) : null}
                </>
              ) : /* Asked first, like every other destructive action here. These
                   are recordings the library cannot reach, so this page is the
                   last place they could be recovered from. */
              storage.reclaimableOrphanIds.length === 0 ? (
                // Every orphan is already on its way out. A disabled button
                // reading "Remove 0" is worse than none.
                <span className="text-muted-foreground text-xs">
                  All of them are already being removed.
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cleanup.isPending}
                  onClick={() => setConfirming("orphans")}
                >
                  <Trash2 aria-hidden />
                  Remove {storage.reclaimableOrphanIds.length}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {storage.documents.length === 0 &&
        storage.orphanedVersionIds.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No recordings are holding space.
          </p>
        ) : storage.documents.length === 0 ? (
          // Every document gone but orphans remaining — the state the e2e suite
          // constructs deliberately. Saying "nothing is holding space" directly
          // under an alert reporting megabytes is the self-contradiction this
          // page exists to avoid.
          <p className="text-muted-foreground text-sm">
            Every recording still holding space belongs to a document that no
            longer exists.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {visibleDocuments.map((document) => (
              <StorageRow key={document.documentId} document={document} />
            ))}
          </ul>
        )}

        {pageCount > 1 ? (
          <nav
            className="flex items-center justify-between gap-3"
            aria-label="Storage pages"
          >
            <span className="text-muted-foreground text-xs tabular-nums">
              {pageStart + 1}–{pageStart + visibleDocuments.length} of{" "}
              {storage.documents.length} documents
            </span>
            <span className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setStoragePage(page - 1)}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= pageCount - 1}
                onClick={() => setStoragePage(page + 1)}
              >
                Next
              </Button>
            </span>
          </nav>
        ) : null}

        <p className="text-muted-foreground text-xs">
          Only recordings marked as made from earlier text can be offered here.
          In this prototype a document&rsquo;s text is written once and never
          edited, so nothing becomes outdated through use — the flag arrives
          with the sample data. Editing will mark recordings itself once the
          text can change.
        </p>

        {refusalReason === null ? null : (
          <Alert variant="destructive">
            <Info aria-hidden />
            <AlertTitle>That cleanup did not finish</AlertTitle>
            <AlertDescription>{refusalReason}</AlertDescription>
          </Alert>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Recent accounting</h2>
        {ledger.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nothing has been reserved yet.
          </p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {ledger.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2"
              >
                <span className="flex items-center gap-2">
                  <Badge
                    variant={
                      entry.kind === "released" ? "outline" : "secondary"
                    }
                    className="text-[10px] uppercase"
                  >
                    {entry.kind}
                  </Badge>
                  <span>{entry.documentTitle}</span>
                </span>
                <span className="text-muted-foreground font-mono text-xs tabular-nums">
                  {entry.kind === "released" ? "−" : ""}
                  {formatMicrodollars(entry.microdollars)}
                </span>
                <span className="text-muted-foreground w-full text-xs">
                  {entry.note}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground text-xs">
          The most recent entries only, not a complete account — the figures
          above are the authority. A generation whose outcome is unknown shows
          its reservation and nothing else, because nobody can yet say whether
          it was spent.
        </p>
      </section>
    </div>
  );
};

const Figure = ({
  term,
  value,
  hint,
}: {
  term: string;
  value: string;
  hint: string;
}) => (
  <div>
    <dt className="text-muted-foreground text-xs">{term}</dt>
    <dd className="font-mono tabular-nums">{value}</dd>
    <dd className="text-muted-foreground mt-0.5 text-xs">{hint}</dd>
  </div>
);

/**
 * A proportion bar.
 *
 * A real `progressbar` role with its values, not a styled div: a figure this
 * page exists to communicate has to be available to a screen reader, and §5's
 * "meaningful status" applies here as much as in the player.
 */
const Meter = ({
  label,
  used,
  total,
  format,
}: {
  label: string;
  used: number;
  total: number;
  format: (value: number) => string;
}) => {
  const filled = percent(used, total);
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-sm">
        <span>{label}</span>
        <span className="font-mono text-xs tabular-nums">
          {format(used)} of {format(total)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={filled}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${format(used)} of ${format(total)}`}
        className="bg-muted h-2 overflow-hidden rounded-full"
      >
        <div
          className={
            filled >= 90 ? "bg-destructive h-full" : "bg-primary h-full"
          }
          style={{ width: `${filled}%` }}
        />
      </div>
    </div>
  );
};

const StorageRow = ({ document }: { document: DocumentStorageEntry }) => (
  <li className="space-y-2 px-4 py-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <Link
        href={`/documents/${document.documentId}`}
        className="text-sm font-medium hover:underline"
      >
        {document.title}
      </Link>
      <span className="text-muted-foreground font-mono text-xs tabular-nums">
        {formatBytes(document.bytes)}
      </span>
    </div>

    <p className="text-muted-foreground text-xs">
      {document.versionCount}{" "}
      {document.versionCount === 1 ? "recording" : "recordings"}
      {document.outdatedVersionCount > 0
        ? `, ${document.outdatedVersionCount} from earlier text (${formatBytes(document.outdatedBytes)})`
        : ""}
      {document.deletingBytes > 0
        ? `, ${formatBytes(document.deletingBytes)} being removed`
        : ""}
    </p>
  </li>
);
