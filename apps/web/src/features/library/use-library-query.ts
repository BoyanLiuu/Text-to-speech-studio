"use client";

import {
  documentQuerySchema,
  type DocumentQuery,
} from "@readalong/shared/contracts";
import { PAGINATION } from "@readalong/shared/limits";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

/**
 * The library's filters, held in the URL.
 *
 * ARCHITECTURE.md §6 puts filter state in the URL rather than in a store, and
 * the reason shows up in behaviour rather than in architecture diagrams: a
 * filtered view can be linked and bookmarked, the back button undoes one filter
 * instead of leaving the page, and a reload does not silently reset to
 * everything.
 *
 * Only non-default values are written. An unfiltered library therefore has a
 * clean `/app/library` URL rather than one carrying six parameters that all say
 * "no opinion" — which also means the parsed query and the URL cannot drift
 * into two spellings of the same view.
 */
export const useLibraryQuery = () => {
  const router = useRouter();
  const searchParams = useSearchParams();

  const query: DocumentQuery = useMemo(() => {
    const raw = {
      q: searchParams.get("q") ?? undefined,
      tags: searchParams.getAll("tags"),
      language: searchParams.get("language") ?? undefined,
      status: searchParams.get("status") ?? undefined,
      // Raw string, so the schema decides. Reading it as `=== "true"` made any
      // other value silently mean false.
      favorite: searchParams.get("favorite") ?? undefined,
      sort: searchParams.get("sort") ?? undefined,
      direction: searchParams.get("direction") ?? undefined,
      offset: searchParams.get("offset") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    };

    const parsed = documentQuerySchema.safeParse(raw);

    if (parsed.success) return parsed.data;

    // One bad parameter used to discard every good one, so
    // `?status=outdated&offset=abc` rendered the whole unfiltered library while
    // the URL still claimed a status filter — and `isFiltered` was false, so
    // nothing offered to clear it. Drop only the fields Zod objected to and
    // keep the rest.
    //
    // The server validates independently and rejects what it must; the
    // browser's job here is to render the closest sensible view of a URL a
    // person may have typed or truncated.
    const rejected = new Set(
      parsed.error.issues.map((issue) => String(issue.path[0])),
    );
    const salvaged = Object.fromEntries(
      Object.entries(raw).filter(([key]) => !rejected.has(key)),
    );
    const retry = documentQuerySchema.safeParse(salvaged);
    return retry.success ? retry.data : documentQuerySchema.parse({});
  }, [searchParams]);

  const write = useCallback(
    (next: Partial<DocumentQuery>, options?: { replace?: boolean }) => {
      const merged = { ...query, ...next };
      const params = new URLSearchParams();

      if (merged.q !== undefined && merged.q.length > 0)
        params.set("q", merged.q);
      // Repeated parameters, not a comma-joined value, so a tag containing a
      // comma cannot split into two.
      merged.tags.forEach((tag) => params.append("tags", tag));
      if (merged.language !== undefined)
        params.set("language", merged.language);
      if (merged.status !== undefined) params.set("status", merged.status);
      if (merged.favorite !== undefined) {
        params.set("favorite", String(merged.favorite));
      }
      if (merged.sort !== "updated") params.set("sort", merged.sort);
      if (merged.direction !== "desc")
        params.set("direction", merged.direction);
      if (merged.offset > 0) params.set("offset", String(merged.offset));
      // Re-emitted, or a URL carrying `?limit=50` silently dropped back to 20 on
      // the first filter click and re-paginated the view mid-interaction.
      if (merged.limit !== PAGINATION.defaultPageSize) {
        params.set("limit", String(merged.limit));
      }

      const search = params.toString();
      const url = search.length > 0 ? `/app/library?${search}` : "/app/library";

      // `replace` for typing, `push` for a deliberate change. Pushing every
      // keystroke would fill the history with one entry per character, so the
      // back button would walk the search term backwards letter by letter
      // instead of leaving the filtered view.
      if (options?.replace === true) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [query, router],
  );

  /**
   * Change a filter. Always resets the offset: staying on page three of a view
   * that now has one page shows an empty list, which reads as "no results" when
   * the real answer is "you are past the end".
   */
  const setFilter = useCallback(
    (next: Partial<DocumentQuery>, options?: { replace?: boolean }) =>
      write({ ...next, offset: 0 }, options),
    [write],
  );

  const setOffset = useCallback((offset: number) => write({ offset }), [write]);

  const clearFilters = useCallback(
    () =>
      write({
        q: undefined,
        tags: [],
        language: undefined,
        status: undefined,
        favorite: undefined,
        offset: 0,
      }),
    [write],
  );

  const isFiltered =
    (query.q !== undefined && query.q.length > 0) ||
    query.tags.length > 0 ||
    query.language !== undefined ||
    query.status !== undefined ||
    query.favorite !== undefined;

  return { query, setFilter, setOffset, clearFilters, isFiltered };
};

/** The query as the search string the API is called with. */
export const libraryQueryToSearch = (query: DocumentQuery): string => {
  const params = new URLSearchParams();
  if (query.q !== undefined && query.q.length > 0) params.set("q", query.q);
  query.tags.forEach((tag) => params.append("tags", tag));
  if (query.language !== undefined) params.set("language", query.language);
  if (query.status !== undefined) params.set("status", query.status);
  if (query.favorite !== undefined) {
    params.set("favorite", String(query.favorite));
  }
  params.set("sort", query.sort);
  params.set("direction", query.direction);
  params.set("offset", String(query.offset));
  params.set("limit", String(query.limit));
  return params.toString();
};
