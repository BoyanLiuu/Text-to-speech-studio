import { AudioLines } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DemoReader } from "@/features/demo/demo-reader";
import { DEMOS, findDemo } from "@/features/demo/catalog";

/**
 * One demo, in the same reader the private workspace uses.
 *
 * Pre-rendered for every demo in the catalog: there is no per-visitor state
 * here, so there is no reason for a server to be involved at request time.
 */
export const generateStaticParams = () =>
  DEMOS.map((demo) => ({ demoId: demo.id }));

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ demoId: string }>;
}): Promise<Metadata> => {
  const { demoId } = await params;
  const demo = findDemo(demoId);
  return demo === undefined
    ? { title: "Demo not found" }
    : { title: demo.title, description: demo.blurb };
};

export default async function DemoPage({
  params,
}: {
  params: Promise<{ demoId: string }>;
}) {
  const { demoId } = await params;
  const demo = findDemo(demoId);
  // 404 for an id the catalog does not list, rather than letting the reader
  // fetch a directory that is not there and report a load failure.
  if (demo === undefined) notFound();

  return (
    <div className="bg-background min-h-dvh px-4 py-6 sm:px-6">
      <div className="mx-auto mb-6 flex max-w-3xl items-center justify-between gap-3">
        <Link href="/demo" className="flex items-center gap-2 hover:underline">
          <AudioLines className="size-4" aria-hidden />
          <span className="text-sm font-medium">All demos</span>
        </Link>
        <Link
          href="/sign-in"
          className="text-muted-foreground text-xs hover:underline"
        >
          Sign in to make your own
        </Link>
      </div>
      <DemoReader demoId={demo.id} />
    </div>
  );
}
