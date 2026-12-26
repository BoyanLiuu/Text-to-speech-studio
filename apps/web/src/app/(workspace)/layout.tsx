import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell/app-shell";
import { WorkspaceGate } from "@/components/app-shell/workspace-gate";
import { MockApiBoundary } from "@/components/mock-api-boundary";

/**
 * Every private route except the reader. `/read/[versionId]` is in the
 * `(reader)` route group and has its own layout — see D016.
 *
 * Three nested gates, in this order, each answering a different question:
 *
 *  1. `MockApiBoundary` — is the mock serving yet? Only in mock builds: since
 *     M05 the backend may be real route handlers, and the gate passes straight
 *     through for those.
 *  2. `AppShell` — the navigation chrome.
 *  3. `WorkspaceGate` — is this person signed in, and allowed in?
 *
 * The shell sits outside the access gate on purpose, so that "Access denied"
 * renders inside the normal layout rather than on a bare page.
 */
export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return (
    <MockApiBoundary>
      <AppShell>
        <WorkspaceGate>{children}</WorkspaceGate>
      </AppShell>
    </MockApiBoundary>
  );
}
