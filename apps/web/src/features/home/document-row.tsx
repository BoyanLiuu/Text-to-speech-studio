import type { DocumentSummary } from "@readalong/shared/contracts";
import { Star } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDuration } from "@/lib/format";

/**
 * One document in a list. The two badges carry the distinction D011 exists to
 * make and that nothing else on screen can express:
 *
 *  - **capability** — what the recording can do. `AUDIO_ONLY` plays but cannot
 *    highlight, because the marks stage failed.
 *  - **compatibility** — whether it still matches the text. `OUTDATED` means
 *    the document was edited after recording; the audio is untouched and still
 *    plays against its own snapshot.
 *
 * Those are independent: a recording can be fully capable and outdated.
 */
export const DocumentRow = ({ document }: { document: DocumentSummary }) => {
  const version = document.latestVersion;

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href={`/app/documents/${document.id}`}
            className="truncate text-sm font-medium underline-offset-4 hover:underline"
          >
            {document.title}
          </Link>
          {document.favorite ? (
            <Star
              className="size-3.5 shrink-0 fill-current"
              aria-label="Favourite"
            />
          ) : null}
        </div>

        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span>{document.codePointCount.toLocaleString()} characters</span>
          {document.languageCodes.length > 0 ? (
            <span>· {document.languageCodes.join(", ")}</span>
          ) : null}
          {version?.durationMs != null ? (
            <span>· {formatDuration(version.durationMs)}</span>
          ) : null}
          {document.tags.map((tag) => (
            <Badge key={tag} variant="outline" className="text-[10px]">
              {tag}
            </Badge>
          ))}
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-end gap-1">
        {version === null ? (
          <Badge variant="outline" className="text-[10px]">
            No recording
          </Badge>
        ) : (
          <>
            {version.capability === "FULL" ? null : (
              <Badge variant="secondary" className="text-[10px]">
                {version.capability === "AUDIO_ONLY"
                  ? "Audio only"
                  : version.capability === "MARKS_ONLY"
                    ? "Timing only"
                    : "Unavailable"}
              </Badge>
            )}
            {version.compatibility === "OUTDATED" ? (
              <Badge variant="outline" className="text-[10px]">
                Text edited since
              </Badge>
            ) : null}
            <span className="text-muted-foreground text-[10px]">
              {version.voiceId}
            </span>
          </>
        )}
      </div>
    </div>
  );
};
