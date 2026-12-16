import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Edit document" };

export default async function EditDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <MilestonePlaceholder milestone="M02" title="Edit document">
      <p>
        Edits the current text of <code>{id}</code>. It never touches a previous
        snapshot: existing recordings keep their original text and keep playing
        against it, and are simply marked as no longer matching. D011.
      </p>
    </MilestonePlaceholder>
  );
}
