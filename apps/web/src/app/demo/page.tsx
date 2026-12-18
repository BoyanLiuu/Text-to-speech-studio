import { AudioLines, ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DEMOS } from "@/features/demo/catalog";

export const metadata: Metadata = {
  title: "Demos",
  description:
    "Read-along demonstrations: text, audio and word timings served as plain files.",
};

/**
 * The public gallery.
 *
 * No account, no API, no service worker. D025 splits the product so that the
 * surface anyone can reach is the surface that cannot spend money — a visitor
 * here could not start a generation if they tried, because there is nothing to
 * start one with.
 */
export default function DemoGalleryPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-10 px-6 py-16">
      <header className="space-y-3">
        <Link href="/" className="flex items-center gap-2 hover:underline">
          <AudioLines className="size-5" aria-hidden />
          <span className="font-semibold tracking-tight">
            Text To Speech Studio
          </span>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Demos</h1>
        <p className="text-muted-foreground text-sm">
          Each demo is a matched set of text, audio and word timings committed
          to the repository and served as plain files. Same reader as the
          private workspace; no database, no sign-in, and nothing synthesized on
          demand.
        </p>
      </header>

      <ul className="space-y-4">
        {DEMOS.map((demo) => (
          <li key={demo.id} className="space-y-2 rounded-md border px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{demo.title}</h2>
              <Badge variant="outline" className="font-mono text-[10px]">
                LOCAL FIXTURE
              </Badge>
            </div>
            <p className="text-muted-foreground text-sm">{demo.blurb}</p>
            <p className="text-muted-foreground text-xs">
              <strong className="font-medium">Shows:</strong> {demo.shows}
            </p>
            <Button size="sm" asChild>
              <Link href={`/demo/${demo.id}`}>
                Open it
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          </li>
        ))}
      </ul>

      <footer className="text-muted-foreground space-y-2 text-xs">
        <p>
          The audio was produced on a development machine, one word at a time,
          so that every timing in it is measured rather than estimated. It
          sounds clipped for exactly that reason — and it is why the
          highlighting can be checked rather than merely admired.
        </p>
        <p>
          <Link href="/" className="underline">
            Back to the front page
          </Link>
        </p>
      </footer>
    </div>
  );
}
