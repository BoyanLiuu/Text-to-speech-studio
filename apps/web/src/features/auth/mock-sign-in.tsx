"use client";

import { AudioLines, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useSession, useSessionActions } from "@/hooks/use-session";
import {
  MOCK_IDENTITIES,
  MOCK_IDENTITY_KEYS,
  type MockIdentityKey,
} from "@/mocks/identities";

/**
 * The phase 1 sign-in: pick one of the mock identities. Clerk's Google OAuth
 * replaces this at M09, and the route stays `/sign-in` so nothing else changes.
 *
 * The not-allowlisted identity is offered here as an equal choice rather than
 * hidden away, because the access-denied screen is a state the design has to
 * get right and a state nobody tests if reaching it is inconvenient.
 */
export const MockSignIn = () => {
  const router = useRouter();
  const { data: session } = useSession();
  const { signIn } = useSessionActions();

  const chooseIdentity = (key: MockIdentityKey) => {
    signIn(key);
    router.push("/home");
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <AudioLines className="size-5" aria-hidden />
          <span className="font-semibold tracking-tight">
            Text To Speech Studio
          </span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-muted-foreground text-sm">
          Creating readings is limited to allowlisted accounts.{" "}
          <Link href="/demo" className="underline underline-offset-4">
            The demos
          </Link>{" "}
          need no account.
        </p>
      </div>

      <div
        className="border-muted-foreground/30 space-y-3 rounded-md border border-dashed p-4"
        role="note"
      >
        <div className="flex items-center gap-2 text-sm font-medium">
          <ShieldAlert className="size-4" aria-hidden />
          Mock sign-in
          <Badge variant="outline" className="font-mono text-[10px]">
            PHASE 1
          </Badge>
        </div>
        <p className="text-muted-foreground text-xs">
          No password, no OAuth and no server. Choosing an identity writes a key
          to this browser&rsquo;s local storage, and the mock API reads it back.
          Google sign-in through Clerk replaces this at M09.
        </p>

        <Separator />

        <div className="grid gap-2">
          {MOCK_IDENTITY_KEYS.map((key) => {
            const identity = MOCK_IDENTITIES[key];
            const active = session?.userId === identity.userId;
            return (
              <Button
                key={key}
                variant={active ? "secondary" : "outline"}
                className="h-auto justify-start py-2 text-left"
                onClick={() => chooseIdentity(key)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {identity.displayName}
                    {active ? " — signed in" : ""}
                  </span>
                  <span className="text-muted-foreground block truncate text-xs font-normal">
                    {identity.email}
                    {identity.allowlisted
                      ? " · allowlisted"
                      : " · not allowlisted"}
                  </span>
                </span>
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
