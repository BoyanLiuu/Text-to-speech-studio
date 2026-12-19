"use client";

import type { AudioVersion } from "@readalong/shared/contracts";
import { AlertTriangle, Headphones, Loader2, Trash2 } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBytes, formatDuration, formatTimestamp } from "@/lib/format";

/**
 * One document's recordings.
 *
 * The whole point of this list is that **capability and snapshot compatibility
 * are different facts** (FEATURE_ARCHITECTURE.md §7), shown separately:
 *
 *  - *capability* is what the recording can do — audio and timings, audio only,
 *    timings only.
 *  - *compatibility* is whether its text is still the document's current text.
 *
 * A recording can be fully capable and outdated at once, and collapsing the two
 * into one "status" is how a reader concludes that editing the text changed the
 * audio. It did not: an outdated recording still plays, against the exact text
 * it was made from (D011).
 */

const CAPABILITY_LABEL: Record<AudioVersion["capability"], string | null> = {
  FULL: null,
  AUDIO_ONLY: "Audio only — no word highlighting",
  MARKS_ONLY: "Timings only — nothing to play",
  UNAVAILABLE: "Nothing usable was produced",
};

export const VersionList = ({
  versions,
  onDelete,
  deletingId,
  generating,
}: {
  versions: AudioVersion[];
  onDelete: (version: AudioVersion) => void;
  /** The version currently being removed, for the pending state. */
  deletingId: string | null;
  /**
   * Generations in flight for this document.
   *
   * A job has no recording until it finishes, so without this the empty state
   * rendered *while a generation was running* and advised the reader to "choose
   * a voice and generate one" — the thing they had just done. Arriving here
   * straight from the editor's Generate button made it worse: no confirmation,
   * and a page telling you to start what you had already started.
   */
  generating: number;
}) => {
  if (versions.length === 0) {
    return (
      <div className="rounded-md border border-dashed px-6 py-10 text-center">
        {generating > 0 ? (
          <>
            <p className="flex items-center justify-center gap-2 text-sm font-medium">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {generating === 1
                ? "A recording is being made"
                : `${generating} recordings are being made`}
            </p>
            <p className="text-muted-foreground mt-1 text-sm">
              It carries on if you leave this page. This list fills in by itself
              when it finishes.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-medium">No recordings yet</p>
            <p className="text-muted-foreground mt-1 text-sm">
              Choose a voice and generate one. The text stays as it is either
              way.
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <ul className="divide-y rounded-md border">
      {versions.map((version) => {
        const capability = CAPABILITY_LABEL[version.capability];
        // `deleting` persisted on the record means an earlier attempt did not
        // finish. The row must stay actionable — disabling delete on it was what
        // stranded it — so only the in-flight request disables the button.
        const inFlight = deletingId === version.id;
        const pending = version.deleting || inFlight;
        const playable =
          version.capability === "FULL" || version.capability === "AUDIO_ONLY";

        return (
          <li
            key={version.id}
            className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
          >
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{version.voiceId}</span>
                <span className="text-muted-foreground text-xs">
                  {version.languageCode}
                </span>
                {version.durationMs !== null ? (
                  <span className="text-muted-foreground text-xs">
                    · {formatDuration(version.durationMs)}
                  </span>
                ) : null}
                <span className="text-muted-foreground text-xs">
                  · {formatBytes(version.sizeBytes)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {capability !== null ? (
                  <Badge variant="secondary" className="text-[10px]">
                    {capability}
                  </Badge>
                ) : null}
                {version.compatibility === "OUTDATED" ? (
                  <Badge variant="outline" className="text-[10px]">
                    Made from older text
                  </Badge>
                ) : null}
                {pending ? (
                  <Badge variant="outline" className="gap-1 text-[10px]">
                    <Loader2 className="size-2.5 animate-spin" aria-hidden />
                    Deleting
                  </Badge>
                ) : null}
              </div>

              <p className="text-muted-foreground font-mono text-[10px]">
                snapshot {version.snapshotHash.slice(0, 12)} ·{" "}
                {formatTimestamp(version.createdAt)}
              </p>

              {version.compatibility === "OUTDATED" ? (
                // The reassurance that stops someone deleting a recording they
                // think is broken. It is not broken; it is simply older.
                <p className="text-muted-foreground max-w-prose text-xs">
                  The document&rsquo;s text has changed since this was made. It
                  still plays, against the text it was made from — nothing was
                  overwritten.
                </p>
              ) : null}
            </div>

            <div className="flex shrink-0 gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={!playable || pending}
                asChild={playable && !pending}
              >
                {playable && !pending ? (
                  <Link href={`/read/${version.id}`}>
                    <Headphones aria-hidden />
                    Listen
                  </Link>
                ) : (
                  <span>
                    <Headphones aria-hidden />
                    Listen
                  </span>
                )}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-9"
                disabled={inFlight}
                aria-label={
                  version.deleting
                    ? `Finish deleting the ${version.voiceId} recording`
                    : `Delete the ${version.voiceId} recording`
                }
                onClick={() => onDelete(version)}
              >
                {pending ? (
                  <Loader2 className="animate-spin" aria-hidden />
                ) : (
                  <Trash2 aria-hidden />
                )}
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
};

/** Shown above the list when any recording no longer matches the text. */
export const OutdatedNotice = ({ count }: { count: number }) => (
  <div className="flex gap-2 rounded-md border px-4 py-3 text-sm">
    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
    <p>
      {count === 1 ? "One recording was" : `${count} recordings were`} made from
      an earlier version of this text. Generating again uses the current text;
      the older {count === 1 ? "recording stays" : "recordings stay"} playable
      as {count === 1 ? "it is" : "they are"}.
    </p>
  </div>
);
