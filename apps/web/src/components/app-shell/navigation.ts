import {
  Briefcase,
  FilePlus2,
  Gauge,
  Home,
  Library,
  Settings,
  type LucideIcon,
} from "lucide-react";

/**
 * The workspace navigation, defined once and rendered by both the desktop
 * sidebar and the mobile sheet. Two renderers over one list, so they cannot
 * drift — which is the usual way a mobile menu ends up missing a route.
 *
 * Order and membership come from D016 and ARCHITECTURE.md §5.
 */
export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown under the label in the mobile sheet, where there is room for it. */
  description: string;
};

export const PRIMARY_NAV: readonly NavItem[] = [
  {
    href: "/app",
    label: "Home",
    icon: Home,
    description: "Continue reading, recent documents and active jobs",
  },
  {
    href: "/app/new",
    label: "New reading",
    icon: FilePlus2,
    description: "Paste or import text and choose a voice",
  },
  {
    href: "/app/library",
    label: "Library",
    icon: Library,
    description: "Every document and recording you have made",
  },
  {
    href: "/app/jobs",
    label: "Jobs",
    icon: Briefcase,
    description: "Generation progress, failures and retries",
  },
  {
    href: "/app/usage",
    label: "Usage",
    icon: Gauge,
    description: "Synthesis budget, storage and cleanup",
  },
  {
    href: "/app/settings",
    label: "Settings",
    icon: Settings,
    description: "Reading preferences and local data",
  },
];

/**
 * Whether a nav item is the active one.
 *
 * Two things this has to get right, and a bare `startsWith` gets both wrong:
 *
 *  - `/app` is exact. Every other route is nested beneath it, so prefix
 *    matching would light up Home on every page in the app.
 *  - The prefix must end at a path segment. `/app/new` would otherwise match a
 *    future `/app/newsletter`, and `/app/jobs` would match `/app/jobsomething`.
 *    Cheap to prevent now, invisible and confusing to debug later.
 */
export const isNavItemActive = (href: string, pathname: string): boolean => {
  if (href === "/app") return pathname === "/app";
  if (pathname === href || pathname.startsWith(`${href}/`)) return true;

  // A document is reached from the library and belongs to it, but lives at
  // `/app/documents/...` rather than under `/app/library`. Without this the
  // sidebar highlights nothing at all while a document is open.
  return href === "/app/library" && pathname.startsWith("/app/documents/");
};
