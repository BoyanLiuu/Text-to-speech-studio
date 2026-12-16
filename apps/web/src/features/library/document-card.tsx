import type { DocumentSummary } from "@readalong/shared/contracts";
import { statusOf } from "@readalong/shared/library";
import { Star } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { formatDuration } from "@/lib/format";

/**
 * One document as a grid tile.
 *
 * The same facts as `DocumentRow`, laid out for scanning rather than reading —
 * and the status comes from the shared `statusOf`, the same function the status
 * filter uses, so a tile cannot claim a state the filter disagrees with.
 */

const STATUS_BADGE: Record<
  ReturnType<typeof statusOf>,
  { label: string; variant: "secondary" | "outline" } | null
> = {
  ready: null,
  outdated: { label: "Text edited since", variant: "outline" },
  partial: { label: "Incomplete recording", variant: "secondary" },
  none: { label: "No recording", variant: "outline" },
};

export const DocumentCard = ({ document }: { document: DocumentSummary }) => {
  const badge = STATUS_BADGE[statusOf(document)];
  const version = document.latestVersion;

  return (
    <Card className="h-full">
      <CardContent className="space-y-2">
        <div className="flex items-start gap-2">
          <Link
            href={`/app/documents/${document.id}`}
            className="line-clamp-2 flex-1 text-sm font-medium underline-offset-4 hover:underline"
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

        <p className="text-muted-foreground text-xs">
          {document.codePointCount.toLocaleString()} characters
          {version?.durationMs != null
            ? ` · ${formatDuration(version.durationMs)}`
            : null}
          {document.languageCodes.length > 0
            ? ` · ${document.languageCodes.join(", ")}`
            : null}
        </p>

        <div className="flex flex-wrap gap-1">
          {badge !== null ? (
            <Badge variant={badge.variant} className="text-[10px]">
              {badge.label}
            </Badge>
          ) : null}
          {document.tags.map((tag) => (
            <Badge key={tag} variant="outline" className="text-[10px]">
              {tag}
            </Badge>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};
