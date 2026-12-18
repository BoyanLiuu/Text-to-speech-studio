import type { Metadata } from "next";
import { ReaderView } from "@/features/reader/reader-view";

export const metadata: Metadata = { title: "Reader" };

export default async function ReaderPage({
  params,
}: {
  params: Promise<{ versionId: string }>;
}) {
  const { versionId } = await params;

  return <ReaderView source={{ kind: "api", versionId }} />;
}
