"use client";

import { LogOut, RefreshCcw, UserCog } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useSession, useSessionActions } from "@/hooks/use-session";
import { MOCK_IDENTITIES, MOCK_IDENTITY_KEYS } from "@/mocks/identities";
import { resetStore } from "@/mocks/store";

/**
 * The development-only identity switcher and local-data reset.
 *
 * FEATURE_ARCHITECTURE.md §1 asks for exactly these two controls: switch test
 * identity, and reset fixtures. They are deliberately conspicuous rather than
 * hidden behind a keyboard shortcut — this panel existing in a build is itself
 * the signal that the build is a prototype, and it must be impossible to
 * mistake the prototype for the product.
 *
 * Phase 1 only. M09 replaces it with the real Clerk account menu.
 */
export const IdentityMenu = () => {
  const { data: session } = useSession();
  const { signIn, signOut } = useSessionActions();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="space-y-2 text-sm">
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="font-mono text-[10px]">
          MOCK
        </Badge>
        <span className="text-muted-foreground truncate">
          {session?.displayName ?? "Signed out"}
        </span>
      </div>

      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
      >
        <UserCog aria-hidden />
        Switch identity
      </Button>

      {expanded ? (
        <div className="space-y-1 pl-2">
          {MOCK_IDENTITY_KEYS.map((key) => {
            const identity = MOCK_IDENTITIES[key];
            const active = session?.userId === identity.userId;
            return (
              <Button
                key={key}
                variant={active ? "secondary" : "ghost"}
                size="sm"
                className="w-full justify-start text-left"
                onClick={() => signIn(key)}
              >
                <span className="truncate">
                  {identity.displayName}
                  {identity.allowlisted ? "" : " — not allowlisted"}
                </span>
              </Button>
            );
          })}

          <Separator className="my-2" />

          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => {
              // Every account, not just this one. This is the only reset in the
              // product: the settings screen that offered per-family resets was
              // removed, because four of its five sections were an inventory of
              // storage keys rather than anything a reader needed.
              resetStore();
              window.location.reload();
            }}
          >
            <RefreshCcw aria-hidden />
            Reset all local data
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={signOut}
          >
            <LogOut aria-hidden />
            Sign out
          </Button>
        </div>
      ) : null}
    </div>
  );
};
