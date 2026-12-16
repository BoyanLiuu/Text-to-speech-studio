import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Usage" };

export default function UsagePage() {
  return (
    <MilestonePlaceholder milestone="M04" title="Usage">
      <p>
        Synthesis consumed, reserved and available for the current month, a
        storage breakdown, cleanup actions, and the recent accounting ledger.
        D023.
      </p>
      <p>
        Historical charts are out of scope. The question this page answers is
        &ldquo;can I generate right now, and if not what do I delete&rdquo; —
        not &ldquo;what did I spend in October&rdquo;.
      </p>
    </MilestonePlaceholder>
  );
}
