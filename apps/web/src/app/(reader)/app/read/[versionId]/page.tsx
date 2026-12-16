import type { Metadata } from "next";
import Link from "next/link";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Reader" };

export default async function ReaderPage({
  params,
}: {
  params: Promise<{ versionId: string }>;
}) {
  const { versionId } = await params;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <MilestonePlaceholder milestone="M03" title="Reader">
        <p>
          Plays version <code>{versionId}</code> while highlighting the word
          being spoken and the sentence around it, and seeks to any word you
          click.
        </p>
        <p>
          This is the screen the product is judged on, and the hard part is not
          the audio element. Polly&rsquo;s speech marks address the text by
          UTF-8 <em>byte</em> offset, which is not a JavaScript string index for
          any text containing a non-ASCII character — so the reader builds a
          byte-to-UTF-16 boundary map, holds the marks in parallel{" "}
          <code>Uint32Array</code>s, binary-searches the active index against{" "}
          <code>currentTime</code> each animation frame, and paints through the
          CSS Custom Highlight API so the document itself never re-renders while
          playing.
        </p>
        <p>
          A version whose timing data failed validation degrades to audio-only
          playback rather than highlighting the wrong words.
        </p>
      </MilestonePlaceholder>

      <Button variant="outline" size="sm" asChild>
        <Link href="/app/library">Back to library</Link>
      </Button>
    </div>
  );
}
