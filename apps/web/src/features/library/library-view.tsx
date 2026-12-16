"use client";

import {
  DOCUMENT_SORTS,
  DOCUMENT_STATUSES,
  documentLibrarySchema,
  type DocumentLibrary,
  type DocumentSort,
  type DocumentStatus,
} from "@readalong/shared/contracts";
import { POLLING } from "@readalong/shared/limits";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownUp,
  FilePlus2,
  LayoutGrid,
  List,
  Search,
  Star,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { DocumentRow } from "@/features/home/document-row";
import { apiGet } from "@/lib/api-client";
import { preferenceKey } from "@/mocks/keys";
import { DocumentCard } from "./document-card";
import { useLibraryQuery, libraryQueryToSearch } from "./use-library-query";

/**
 * The library (D020): list or grid, title search, filters, four sorts and
 * server pagination.
 *
 * Filters live in the URL — see `useLibraryQuery`. The view mode does not: it
 * is a preference about this device, not a description of what is being looked
 * at, so sharing a link should not impose the sender's choice of grid.
 */

const SORT_LABELS: Record<DocumentSort, string> = {
  updated: "Last changed",
  created: "Created",
  title: "Title",
  duration: "Length",
};

const STATUS_LABELS: Record<DocumentStatus, string> = {
  ready: "Ready to read",
  outdated: "Text edited since",
  partial: "Incomplete recording",
  none: "No recording",
};

const VIEW_STORAGE_KEY = preferenceKey("library-view");
const VIEW_EVENT = "readalong:library-view-change";

type LibraryViewMode = "list" | "grid";

const readViewPreference = (): LibraryViewMode => {
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return stored === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
};

const writeViewPreference = (mode: LibraryViewMode): void => {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
  } catch {
    /* private browsing; the choice simply will not persist */
  }
  // `storage` does not fire in the tab that wrote the value, so this is what
  // tells the current tab to re-read.
  window.dispatchEvent(new Event(VIEW_EVENT));
};

const subscribeToViewPreference = (onChange: () => void): (() => void) => {
  window.addEventListener("storage", onChange);
  window.addEventListener(VIEW_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(VIEW_EVENT, onChange);
  };
};

export const LibraryView = () => {
  const { query, setFilter, setOffset, clearFilters, isFiltered } =
    useLibraryQuery();

  // Mirrors the URL's `q` into an input that updates on every keystroke, so
  // typing is not waiting on a round trip. The URL — and so the request — is
  // written on the debounce below.
  const [draftSearch, setDraftSearch] = useState(query.q ?? "");

  /**
   * Resync the box when the URL's `q` changes from outside — a Back, a Forward,
   * or a pasted link.
   *
   * Without it the mirror was one-way: Back restored `?q=work`, the input still
   * held the newer text, and 300 ms later the debounce wrote the input's value
   * back over the URL — so Back appeared not to work for the one filter that is
   * mirrored into local state, which is the filter people use most.
   *
   * Adjusted during render rather than in an effect. React re-renders
   * immediately without committing the first pass, so there is no extra paint;
   * an effect would both flash the stale value and trip
   * `react-hooks/set-state-in-effect`. Our own debounced write leaves `q` equal
   * to `draftSearch`, so this is a no-op for it and typing keeps focus.
   */
  const [syncedQ, setSyncedQ] = useState(query.q);
  if (query.q !== syncedQ) {
    setSyncedQ(query.q);
    setDraftSearch(query.q ?? "");
  }

  /**
   * The view mode, read from storage through `useSyncExternalStore`.
   *
   * It is an external value, so the alternatives are both wrong: a lazy
   * `useState` initialiser reads storage during render and renders different
   * markup on the server, which hydrates with a mismatch; an effect that calls
   * `setState` re-renders the whole list an extra time and is what
   * `react-hooks/set-state-in-effect` exists to catch. This is the hook for
   * exactly this case, and it gets cross-tab changes for free.
   */
  const view = useSyncExternalStore(
    subscribeToViewPreference,
    readViewPreference,
    // Server snapshot. The list is the default, so a shared link renders the
    // same for everyone before hydration.
    () => "list" as const,
  );

  // 300 ms, per ARCHITECTURE.md §8. `replace` rather than `push`, or the back
  // button would walk the search term backwards one letter at a time instead of
  // leaving the filtered view.
  useEffect(() => {
    const current = query.q ?? "";
    if (draftSearch === current) return;
    const timer = window.setTimeout(() => {
      setFilter(
        { q: draftSearch.length > 0 ? draftSearch : undefined },
        { replace: true },
      );
    }, POLLING.searchDebounceMs);
    return () => window.clearTimeout(timer);
  }, [draftSearch, query.q, setFilter]);

  const search = libraryQueryToSearch(query);
  const { data, isPending, isError, error, refetch, isPlaceholderData } =
    useQuery<DocumentLibrary>({
      queryKey: ["library", search],
      queryFn: ({ signal }) =>
        apiGet(`/api/v1/documents?${search}`, documentLibrarySchema, {
          signal,
        }),
      // Keeps the previous page on screen while the next one loads, so paging
      // does not blank the list and jump the scroll position.
      placeholderData: (previous) => previous,
    });

  if (isError) {
    return (
      <div className="max-w-md space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">Library</h1>
        <p className="text-muted-foreground text-sm">
          The library could not be loaded. Nothing has been lost — this page
          only reads.
        </p>
        <p className="text-muted-foreground break-words font-mono text-xs">
          {error.message}
        </p>
        <Button size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const page = query.limit > 0 ? Math.floor(query.offset / query.limit) + 1 : 1;
  // An offset past the end of the current results. Reachable from a bookmarked
  // link, or by switching identity while on page two — `signIn` clears the
  // cache without navigating, so the offset survives into a smaller library.
  const strandedPastEnd =
    data !== undefined && data.items.length === 0 && query.offset > 0;
  const pageCount =
    data === undefined ? 1 : Math.max(1, Math.ceil(data.total / query.limit));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Library</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {data === undefined
              ? "Loading…"
              : `${data.total.toLocaleString()} of ${data.unfilteredTotal.toLocaleString()} document${data.unfilteredTotal === 1 ? "" : "s"}`}
          </p>
        </div>
        <Button asChild>
          <Link href="/app/new">
            <FilePlus2 aria-hidden />
            New reading
          </Link>
        </Button>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[14rem] flex-1 space-y-1.5">
            <Label htmlFor="library-search">Search titles</Label>
            <div className="relative">
              <Search
                className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2"
                aria-hidden
              />
              <Input
                id="library-search"
                value={draftSearch}
                onChange={(event) => setDraftSearch(event.target.value)}
                placeholder="Title contains…"
                className="pl-8"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="library-sort">Sort by</Label>
            <select
              id="library-sort"
              value={query.sort}
              onChange={(event) =>
                setFilter({ sort: event.target.value as DocumentSort })
              }
              className="border-input bg-background h-9 rounded-md border px-3 text-sm"
            >
              {DOCUMENT_SORTS.map((sort) => (
                <option key={sort} value={sort}>
                  {SORT_LABELS[sort]}
                </option>
              ))}
            </select>
          </div>

          <Button
            variant="outline"
            size="sm"
            className="h-9"
            onClick={() =>
              setFilter({
                direction: query.direction === "desc" ? "asc" : "desc",
              })
            }
          >
            <ArrowDownUp aria-hidden />
            {query.direction === "desc" ? "Descending" : "Ascending"}
          </Button>

          <div
            className="flex h-9 items-center gap-1"
            role="group"
            aria-label="View mode"
          >
            {(["list", "grid"] as const).map((mode) => (
              <Button
                key={mode}
                variant={view === mode ? "secondary" : "ghost"}
                size="icon"
                className="size-9"
                aria-pressed={view === mode}
                aria-label={mode === "list" ? "List view" : "Grid view"}
                onClick={() => writeViewPreference(mode)}
              >
                {mode === "list" ? (
                  <List aria-hidden />
                ) : (
                  <LayoutGrid aria-hidden />
                )}
              </Button>
            ))}
          </div>
        </div>

        {data !== undefined ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant={query.favorite === true ? "secondary" : "outline"}
              size="sm"
              onClick={() =>
                setFilter({
                  favorite: query.favorite === true ? undefined : true,
                })
              }
            >
              <Star
                className={cn(
                  "size-3.5",
                  query.favorite === true && "fill-current",
                )}
                aria-hidden
              />
              Favourites ({data.facets.favoriteCount})
            </Button>

            {DOCUMENT_STATUSES.map((status) => (
              <Button
                key={status}
                variant={query.status === status ? "secondary" : "outline"}
                size="sm"
                onClick={() =>
                  setFilter({
                    status: query.status === status ? undefined : status,
                  })
                }
              >
                {STATUS_LABELS[status]}
              </Button>
            ))}

            {data.facets.languages.map((language) => (
              <Button
                key={language.code}
                variant={
                  query.language === language.code ? "secondary" : "outline"
                }
                size="sm"
                onClick={() =>
                  setFilter({
                    language:
                      query.language === language.code
                        ? undefined
                        : language.code,
                  })
                }
              >
                {language.code} ({language.count})
              </Button>
            ))}

            {data.facets.tags.map((tag) => {
              const selected = query.tags.includes(tag.name);
              return (
                <Button
                  key={tag.name}
                  variant={selected ? "secondary" : "outline"}
                  size="sm"
                  onClick={() =>
                    setFilter({
                      tags: selected
                        ? query.tags.filter((name) => name !== tag.name)
                        : [...query.tags, tag.name],
                    })
                  }
                >
                  #{tag.name} ({tag.count})
                </Button>
              );
            })}

            {isFiltered ? (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <X aria-hidden />
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {isPending ? (
        <div className="space-y-3" aria-busy>
          {Array.from({ length: 6 }, (_unused, index) => (
            <Skeleton key={index} className="h-16" />
          ))}
          <span className="sr-only">Loading your library</span>
        </div>
      ) : strandedPastEnd ? (
        <PastEndState total={data.total} onFirstPage={() => setOffset(0)} />
      ) : data.items.length === 0 ? (
        <EmptyState isFiltered={isFiltered} onClear={clearFilters} />
      ) : (
        <>
          <div
            className={cn(
              "transition-opacity",
              isPlaceholderData && "opacity-60",
            )}
            aria-busy={isPlaceholderData}
          >
            {view === "list" ? (
              <ul className="divide-y rounded-md border">
                {data.items.map((document) => (
                  <li key={document.id} className="px-4 py-3">
                    <DocumentRow document={document} />
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {data.items.map((document) => (
                  <li key={document.id}>
                    <DocumentCard document={document} />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <nav
            className="flex items-center justify-between gap-4"
            aria-label="Pagination"
          >
            <Button
              variant="outline"
              size="sm"
              disabled={query.offset === 0}
              onClick={() => setOffset(Math.max(0, query.offset - query.limit))}
            >
              Previous
            </Button>
            <p className="text-muted-foreground text-xs tabular-nums">
              Page {page} of {pageCount}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={data.nextOffset === null}
              onClick={() => {
                if (data.nextOffset !== null) setOffset(data.nextOffset);
              }}
            >
              Next
            </Button>
          </nav>
        </>
      )}
    </div>
  );
};

/**
 * Past the end of the results, which is not the same as having none.
 *
 * Showing the unfiltered "No documents yet" here produced a flat contradiction:
 * the header said "1 of 1 document" while the body said there were none and
 * offered to create one — and because the pagination nav is hidden on an empty
 * page, there was no Previous button to get back with.
 */
const PastEndState = ({
  total,
  onFirstPage,
}: {
  total: number;
  onFirstPage: () => void;
}) => (
  <div className="rounded-md border border-dashed px-6 py-10 text-center">
    <p className="text-sm font-medium">You are past the last page</p>
    <p className="text-muted-foreground mt-1 text-sm">
      {total === 0
        ? "This view has no results."
        : `This view has ${total.toLocaleString()} document${total === 1 ? "" : "s"}, which fit on fewer pages than this.`}
    </p>
    <Button variant="outline" size="sm" className="mt-3" onClick={onFirstPage}>
      Back to the first page
    </Button>
  </div>
);

const EmptyState = ({
  isFiltered,
  onClear,
}: {
  isFiltered: boolean;
  onClear: () => void;
}) => (
  // Two different situations needing completely different advice, which is what
  // `unfilteredTotal` exists to distinguish. Telling someone with forty
  // documents to "create your first" is the version that reads as a bug.
  <div className="rounded-md border border-dashed px-6 py-10 text-center">
    {isFiltered ? (
      <>
        <p className="text-sm font-medium">Nothing matches these filters</p>
        <p className="text-muted-foreground mt-1 text-sm">
          Your documents are still here — the filters just exclude all of them.
        </p>
        <Button variant="outline" size="sm" className="mt-3" onClick={onClear}>
          <X aria-hidden />
          Clear filters
        </Button>
      </>
    ) : (
      <>
        <p className="text-sm font-medium">No documents yet</p>
        <p className="text-muted-foreground mt-1 text-sm">
          Paste or import some text and pick a voice.
        </p>
        <Button size="sm" className="mt-3" asChild>
          <Link href="/app/new">
            <FilePlus2 aria-hidden />
            New reading
          </Link>
        </Button>
      </>
    )}
  </div>
);
