import type { Metadata } from "next";
import Link from "next/link";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Demos" };

export default function DemoGalleryPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-6 py-16">
      <MilestonePlaceholder milestone="M04" title="Demos">
        <p>
          A small static gallery, open to anyone. Each demo is a matched set of
          text, audio and speech marks committed to the repository and served as
          plain files — the same reader, with no database, no authentication and
          no synthesis behind it. D025.
        </p>
        <p>
          Public visitors can never trigger generation. That is the whole point
          of the split: the surface anyone can reach is the surface that cannot
          spend money.
        </p>
      </MilestonePlaceholder>

      <Button variant="outline" size="sm" asChild>
        <Link href="/">Back to the landing page</Link>
      </Button>
    </div>
  );
}
