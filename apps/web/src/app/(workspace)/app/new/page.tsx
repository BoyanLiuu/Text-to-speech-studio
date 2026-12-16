import type { Metadata } from "next";
import { DocumentEditor } from "@/features/editor/document-editor";

export const metadata: Metadata = { title: "New reading" };

export default function NewReadingPage() {
  return <DocumentEditor />;
}
