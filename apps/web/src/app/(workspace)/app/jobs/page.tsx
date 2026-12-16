import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Jobs" };

export default function JobsPage() {
  return (
    <MilestonePlaceholder milestone="M02" title="Jobs">
      <p>
        Active, completed and needs-attention, with per-stage detail. The active
        list polls in one batched request every five seconds, pauses when the
        tab is hidden or offline, and stops entirely once every job is terminal.
        D022.
      </p>
      <p>
        Retry is offered only for a <em>confirmed</em> failed stage. A job whose
        outcome is unknown offers nothing until reconciliation establishes what
        actually happened, because retrying it could pay for the same synthesis
        twice.
      </p>
    </MilestonePlaceholder>
  );
}
