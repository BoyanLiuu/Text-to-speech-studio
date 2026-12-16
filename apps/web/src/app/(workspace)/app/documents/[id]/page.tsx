import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Document" };

export default async function DocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <MilestonePlaceholder milestone="M02" title="Document">
      <p>
        Three tabs for <code>{id}</code>: audio versions by default, the current
        text, and the job activity that produced each recording. D021.
      </p>
      <p>
        Generation state, snapshot compatibility and local progress are shown as
        three separate things, because they really are three separate things — a
        recording can be complete, outdated, and half-listened-to at once.
      </p>
    </MilestonePlaceholder>
  );
}
