import type { Metadata } from "next";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";

export const metadata: Metadata = { title: "Library" };

export default function LibraryPage() {
  return (
    <MilestonePlaceholder milestone="M02" title="Library">
      <p>
        Every document, as a list or a grid, with title search, tag, language,
        status and favourite filters, and server pagination with a stable sort.
        D020.
      </p>
      <p>
        Local reading progress stays per item here. Sorting or filtering the
        whole library by progress is deliberately deferred — progress lives only
        on this device, so the server cannot order by it without a data pipeline
        that does not exist.
      </p>
    </MilestonePlaceholder>
  );
}
