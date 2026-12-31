"use client";

import { ShieldX } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { MOCK_API_ENABLED } from "@/mocks/enabled";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/hooks/use-session";

/**
 * Three outcomes, because D009 makes them three different things and collapsing
 * any two of them produces a screen that lies:
 *
 *  - **No session** → sign in. Not an error.
 *  - **Session, not allowlisted** → access denied. The user is who they say
 *    they are; the server simply does not permit them. Signing in again will
 *    not help, so the page does not offer it.
 *  - **Session, allowlisted** → the workspace.
 *
 * This gate is presentation only. It is NOT the authorization boundary — every
 * endpoint checks the allowlist itself (see `authorize()` in the handlers, and
 * the real service layer from M05). A gate in the browser decides what to draw,
 * never what is permitted.
 */
export const WorkspaceGate = ({ children }: { children: ReactNode }) => {
  const { data: session, isPending, isError, refetch } = useSession();

  if (isPending) {
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-full max-w-md" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
        <span className="sr-only">Loading your workspace</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-lg font-semibold">Could not read your session</h1>
        <p className="text-muted-foreground text-sm">
          The request for your session failed. Nothing has been lost — this page
          only reads.
        </p>
        <Button size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  if (session === null) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-lg font-semibold">Sign in to continue</h1>
        <p className="text-muted-foreground text-sm">
          Creating documents and generating speech is limited to allowlisted
          accounts, because synthesis costs money. The public demos need no
          account at all.
        </p>
        <div className="flex gap-2">
          {/*
            Only where there is somewhere to go. In a build without the mock,
            `/sign-in` renders "no sign-in in this build" — so offering the
            button sent the reader to a page whose only message is that the thing
            they just clicked does not exist. A dead end dressed as the next
            step, which is worse than saying nothing.

            Clerk arrives at M09 and this becomes unconditional again.
          */}
          {MOCK_API_ENABLED ? (
            <Button size="sm" asChild>
              <Link href="/sign-in">Sign in</Link>
            </Button>
          ) : null}
          <Button size="sm" variant="outline" asChild>
            <Link href="/demo">Browse the demos</Link>
          </Button>
        </div>
        {MOCK_API_ENABLED ? null : (
          <p className="text-muted-foreground text-sm">
            This build has no sign-in screen yet — Google sign-in through Clerk
            arrives at M09.
          </p>
        )}
      </div>
    );
  }

  if (!session.allowlisted) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <ShieldX className="size-5" aria-hidden />
          Access denied
        </h1>
        <p className="text-muted-foreground text-sm">
          {/* The address when there is one, because naming the refused account
              is the point of this screen — somebody has to know which one to ask
              about, or which to switch away from. A row created on first sight
              has no address until something copies it across from Clerk, and an
              invented one would be worse than this sentence. */}
          {session.email === null ? (
            <>This account is not on the allowlist.</>
          ) : (
            <>
              You are signed in as{" "}
              <span className="font-medium">{session.email}</span>, but that
              account is not on the allowlist.
            </>
          )}{" "}
          Signing in again will not change this — the allowlist is held on the
          server.
        </p>
        <Button size="sm" variant="outline" asChild>
          <Link href="/demo">Browse the demos instead</Link>
        </Button>
      </div>
    );
  }

  return children;
};
