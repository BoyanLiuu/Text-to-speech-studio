import type { Metadata } from "next";
import { DocumentTextEditor } from "@/features/editor/document-text-editor";

export const metadata: Metadata = { title: "Edit document" };

/**
 * Editing a saved document's text.
 *
 * A thin server component over a client editor: the text has to be fetched,
 * validated as it is typed and saved with a `PATCH`, all of which are the
 * client's. The title is deliberately not editable here — renaming already has
 * its own control on the document page, and two places to change one field is
 * two places for it to disagree.
 */
export default async function EditDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    // No padding of its own: the workspace `<main>` already supplies
    // `px-4 py-6 sm:px-6 lg:px-8 lg:py-8`, and adding more here indented this
    // one page further than every other. The width cap stays — a prose editor
    // wants a measure, and the textarea is the only thing on the page.
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Edit text</h1>
        <p className="text-muted-foreground text-sm">
          Changes what a new recording would say. Recordings already made keep
          the words they were made from.
        </p>
      </div>
      <DocumentTextEditor documentId={id} />
    </div>
  );
}
