import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <MilestonePlaceholder milestone="M04" title="Settings">
      <p>
        Generation defaults, reading and playback preferences, local privacy
        controls and the account. D024 — all of it local-first, with no settings
        table in the database.
      </p>
      <p>
        The reset here is scoped to one account and to local data only: reading
        progress, drafts and preferences. It never deletes a document or a
        recording, which is why it is separate from the scenario reset in the
        sidebar.
      </p>
    </MilestonePlaceholder>
  );
}
