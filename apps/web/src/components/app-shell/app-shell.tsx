"use client";

import { AudioLines, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { IdentityMenu } from "./identity-menu";
import { PRIMARY_NAV, isNavItemActive } from "./navigation";

/**
 * The workspace chrome: a permanent sidebar from `lg` up, a header with a sheet
 * below it. D016 and D027 — one layout, CSS-first, feature parity rather than a
 * reduced mobile build.
 *
 * The reader at `/app/read/[versionId]` deliberately does NOT use this shell.
 * It is a separate layout with no sidebar, because reading is the one task the
 * navigation competes with.
 */

const NavLinks = ({
  pathname,
  onNavigate,
  withDescriptions = false,
}: {
  pathname: string;
  onNavigate?: () => void;
  withDescriptions?: boolean;
}) => (
  <nav aria-label="Workspace" className="grid gap-1">
    {PRIMARY_NAV.map((item) => {
      const active = isNavItemActive(item.href, pathname);
      const Icon = item.icon;
      return (
        <Link
          key={item.href}
          href={item.href}
          onClick={onNavigate}
          aria-current={active ? "page" : undefined}
          className={cn(
            "focus-visible:ring-ring flex items-start gap-3 rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2",
            active
              ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
          )}
        >
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate">{item.label}</span>
            {withDescriptions ? (
              <span className="text-muted-foreground mt-0.5 block text-xs">
                {item.description}
              </span>
            ) : null}
          </span>
        </Link>
      );
    })}
  </nav>
);

const Wordmark = ({ onNavigate }: { onNavigate?: () => void }) => (
  <Link
    href="/app"
    onClick={onNavigate}
    className="flex items-center gap-2 font-semibold tracking-tight"
  >
    <AudioLines className="size-5" aria-hidden />
    Text To Speech Studio
  </Link>
);

export const AppShell = ({ children }: { children: ReactNode }) => {
  const pathname = usePathname();
  const [sheetOpen, setSheetOpen] = useState(false);

  // Tapping a link must close the sheet, or a phone navigates behind a menu
  // that stays open over the page it just opened. That is handled where it
  // belongs — in the links' own `onNavigate` below — rather than by an effect
  // watching `pathname`, which sets state synchronously during render and
  // triggers a cascading re-render of the whole shell.
  //
  // Back and forward are the case `onNavigate` cannot see, because no link was
  // clicked. Subscribing to `popstate` and closing from its callback is the
  // shape the effect rule actually asks for: react to an external system,
  // rather than mirror React state into more React state.
  useEffect(() => {
    const close = () => setSheetOpen(false);
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, []);

  return (
    <div className="bg-background min-h-dvh lg:grid lg:grid-cols-[16rem_1fr]">
      <aside className="bg-sidebar text-sidebar-foreground border-sidebar-border hidden border-r lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
        <div className="px-4 py-5">
          <Wordmark />
        </div>
        <div className="flex-1 px-2">
          <NavLinks pathname={pathname} />
        </div>
        <div className="border-sidebar-border border-t px-4 py-4">
          <IdentityMenu />
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="bg-background/80 supports-[backdrop-filter]:bg-background/60 sticky top-0 z-20 flex items-center gap-3 border-b px-4 py-3 backdrop-blur lg:hidden">
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open menu">
                <Menu aria-hidden />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[18rem] p-0">
              <SheetHeader className="px-4 py-5 text-left">
                <SheetTitle asChild>
                  <Wordmark onNavigate={() => setSheetOpen(false)} />
                </SheetTitle>
                <SheetDescription className="sr-only">
                  Workspace navigation
                </SheetDescription>
              </SheetHeader>
              <div className="px-2">
                <NavLinks
                  pathname={pathname}
                  onNavigate={() => setSheetOpen(false)}
                  withDescriptions
                />
              </div>
              <div className="mt-auto border-t px-4 py-4">
                <IdentityMenu />
              </div>
            </SheetContent>
          </Sheet>
          <Wordmark />
        </header>

        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
};
