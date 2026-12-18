import {
  Briefcase,
  FilePlus2,
  Gauge,
  Home,
  Library,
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
    href: "/home",
    label: "Home",
    icon: Home,
    description: "Continue reading, recent documents and active jobs",
  },
  {
    href: "/new",
    label: "New reading",
    icon: FilePlus2,
    description: "Paste or import text and choose a voice",
  },
  {
    href: "/library",
    label: "Library",
    icon: Library,
    description: "Every document and recording you have made",
  },
  {
    href: "/jobs",
    label: "Jobs",
    icon: Briefcase,
    description: "Generation progress, failures and retries",
  },
  {
    href: "/usage",
    label: "Usage",
    icon: Gauge,
    description: "Synthesis budget, storage and cleanup",
  },
];

/**
 * Whether a nav item is the active one.
 *
 * The rule a bare `startsWith` gets wrong: **the prefix must end at a path
 * segment.** `/new` would otherwise match a future `/newsletter`, and `/jobs`
 * would match `/jobsomething`. Cheap to prevent now, invisible and confusing to
 * debug later.
 *
 * Home needed a special case when the dashboard was `/app` and every other page
 * hung beneath it — prefix matching lit Home up everywhere. Flattening the
 * routes made it a sibling with no children of its own, so the exact match it
 * used to need is now what `pathname === href` already gives, and the special
 * case has been removed rather than left as a guard against a shape that no
 * longer exists.
 */
export const isNavItemActive = (href: string, pathname: string): boolean => {
  if (pathname === href || pathname.startsWith(`${href}/`)) return true;

  // A document is reached from the library and belongs to it, but lives at
  // `/documents/...` rather than under `/library`. Without this the
  // sidebar highlights nothing at all while a document is open.
  return href === "/library" && pathname.startsWith("/documents/");
};
