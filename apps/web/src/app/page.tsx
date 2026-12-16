import { AudioLines, ArrowRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * The public landing page. No account, no API call, no paid service — D025
 * keeps every public surface off the generation path entirely, so this route
 * must stay free of private queries even as the rest of the app grows.
 */
export default function LandingPage() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-center gap-10 px-6 py-16">
      <header className="space-y-4">
        <div className="flex items-center gap-2">
          <AudioLines className="size-5" aria-hidden />
          <span className="font-semibold tracking-tight">ReadAlong Studio</span>
          <Badge variant="outline" className="font-mono text-[10px]">
            PROTOTYPE
          </Badge>
        </div>
        <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
          Hear your reading, and watch it keep up with you.
        </h1>
        <p className="text-muted-foreground max-w-xl text-base">
          Paste an article, a chapter or a page of Spanish news. Pick a voice.
          ReadAlong Studio turns it into speech with word-level timing, then
          highlights each word as it is spoken and seeks to any word you click.
        </p>
      </header>

      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link href="/demo">
            Try a demo
            <ArrowRight aria-hidden />
          </Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/sign-in">Sign in</Link>
        </Button>
      </div>

      <section className="text-muted-foreground space-y-2 text-sm">
        <p>
          The demos need no account and cost nothing to run. Creating your own
          readings is limited to allowlisted accounts, because speech synthesis
          is billed per character.
        </p>
        <p>
          This build is a phase 1 prototype: every API response comes from a
          service worker running in your browser, and no external service is
          contacted at all.
        </p>
      </section>
    </div>
  );
}
