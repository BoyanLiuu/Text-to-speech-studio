import type { ReactNode } from "react";
import { WorkspaceGate } from "@/components/app-shell/workspace-gate";
import { MockApiBoundary } from "@/components/mock-api-boundary";

/**
 * The reader's layout. It is in the `(reader)` route group rather than under
 * `(workspace)` precisely so that it does NOT inherit the sidebar — App Router
 * layouts always nest, so the only way to have a sibling layout at the same URL
 * depth is a different group. The URL is still `/app/read/[versionId]`; route
 * groups do not appear in it.
 *
 * It keeps the same access gate as the workspace, because the reader is just as
 * private, but none of the navigation. D016: reading is the one task the
 * navigation competes with.
 *
 * M03 adds the reader chrome and the bottom player with its safe-area inset
 * here.
 */
export default function ReaderLayout({ children }: { children: ReactNode }) {
  return (
    <MockApiBoundary>
      <div className="bg-background min-h-dvh px-4 py-6 sm:px-6">
        <WorkspaceGate>{children}</WorkspaceGate>
      </div>
    </MockApiBoundary>
  );
}
