import { Construction } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/**
 * A route that exists and is reachable but is not built yet.
 *
 * M01's acceptance criterion is "all routes accessible locally", and a 404 is
 * not accessible. This states which milestone fills the route in and what it
 * will contain, so walking the app shows the shape of the whole product rather
 * than a wall of identical "coming soon" cards — and so nobody mistakes an
 * unbuilt screen for a broken one.
 *
 * Every instance of this is deleted by M04. If one survives the phase gate,
 * something was missed.
 */
export const MilestonePlaceholder = ({
  milestone,
  title,
  children,
}: {
  milestone: string;
  title: string;
  children: React.ReactNode;
}) => (
  <div className="max-w-2xl space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <Badge variant="secondary" className="gap-1">
        <Construction className="size-3" aria-hidden />
        {milestone}
      </Badge>
    </div>
    <div className="text-muted-foreground space-y-2 text-sm">{children}</div>
  </div>
);
