import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6">
      <h1 className="text-xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted-foreground text-sm">
        There is nothing at this address.
      </p>
      <div className="flex gap-2">
        <Button size="sm" asChild>
          <Link href="/home">Workspace</Link>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/">Landing page</Link>
        </Button>
      </div>
    </div>
  );
}
