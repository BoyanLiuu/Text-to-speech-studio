import type { Metadata } from "next";
import Link from "next/link";
import { MilestonePlaceholder } from "@/components/milestone-placeholder";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Demo" };

export default async function DemoPage({
  params,
}: {
  params: Promise<{ demoId: string }>;
}) {
  const { demoId } = await params;

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-6 py-16">
      <MilestonePlaceholder milestone="M04" title="Demo">
        <p>
          Demo <code>{demoId}</code> in the same reader the private workspace
          uses, reading committed fixture assets rather than anything generated
          on demand.
        </p>
        <p>
          Sharing the reader is deliberate: a separate public player would be a
          second implementation of the hardest code in the project, and the two
          would drift.
        </p>
      </MilestonePlaceholder>

      <Button variant="outline" size="sm" asChild>
        <Link href="/demo">All demos</Link>
      </Button>
    </div>
  );
}
