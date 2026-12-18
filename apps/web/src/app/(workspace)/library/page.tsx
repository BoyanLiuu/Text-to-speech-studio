import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryView } from "@/features/library/library-view";

export const metadata: Metadata = { title: "Library" };

export default function LibraryPage() {
  // `useSearchParams` requires a Suspense boundary, because the filters are read
  // from the URL on the client and the shell can be prerendered without them.
  return (
    <Suspense fallback={null}>
      <LibraryView />
    </Suspense>
  );
}
