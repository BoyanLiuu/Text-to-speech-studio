import type {
  DocumentFacets,
  DocumentQuery,
  DocumentStatus,
  DocumentSummary,
} from "../contracts/index";

/**
 * Filtering, sorting and paging a library.
 *
 * In `shared` rather than beside the mock handler, because it is the
 * specification of what the endpoint means. From M05 this runs as SQL and the
 * two must agree — the tests here are the statement of that agreement, and they
 * keep working as a reference when the implementation moves.
 *
 * Source: ARCHITECTURE.md §5 and §8, FEATURE_ARCHITECTURE.md §7, D020.
 */

/**
 * The status a document presents in the library.
 *
 * `outdated` is checked **before** capability, because it is the more important
 * thing to know: a complete recording whose text has since been edited is
 * misleading in a way that a partial-but-current one is not. A document can be
 * both, and this is the order the badges use.
 */
export const statusOf = (document: DocumentSummary): DocumentStatus => {
  const version = document.latestVersion;
  if (version === null) return "none";
  if (version.compatibility === "OUTDATED") return "outdated";
  if (version.capability === "FULL") return "ready";
  return "partial";
};

/**
 * Case- and accent-insensitive comparison key.
 *
 * NFD then stripping combining marks is what makes "cafe" find "café" — without
 * it, searching a multilingual library requires typing the accents, which is
 * exactly the audience this product is for. `toLocaleLowerCase` rather than
 * `toLowerCase` so Turkish dotless i behaves.
 */
const searchKey = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

const matchesQuery = (
  document: DocumentSummary,
  query: DocumentQuery,
): boolean => {
  if (query.q !== undefined && query.q.length > 0) {
    if (!searchKey(document.title).includes(searchKey(query.q))) return false;
  }

  // Every listed tag must be present. Tags narrow; a document carrying only one
  // of two selected tags is not a match, which is what makes selecting a second
  // tag useful rather than merely different.
  if (query.tags.length > 0) {
    const owned = new Set(document.tags);
    if (!query.tags.every((tag) => owned.has(tag))) return false;
  }

  // "Matches a document with ANY version in this language" (§7). A document
  // read in both English and Spanish belongs under both.
  if (query.language !== undefined && query.language.length > 0) {
    if (!document.languageCodes.includes(query.language)) return false;
  }

  if (query.status !== undefined && statusOf(document) !== query.status) {
    return false;
  }

  if (query.favorite !== undefined && document.favorite !== query.favorite) {
    return false;
  }

  return true;
};

/**
 * Compare on the requested key, then **always** on id.
 *
 * The tie-break is not cosmetic. Offset pagination asks the server for rows 20
 * to 39 in a second request; if two documents share an `updatedAt` and the
 * order between them is undefined, they can swap between the two requests, so
 * one appears on both pages and another on neither. Fixture timestamps collide
 * readily and real ones do too — a bulk import gives every document the same
 * second.
 */
const compareBy = (
  sort: DocumentQuery["sort"],
  direction: DocumentQuery["direction"],
) => {
  const sign = direction === "asc" ? 1 : -1;

  return (a: DocumentSummary, b: DocumentSummary): number => {
    let primary = 0;

    switch (sort) {
      case "updated":
        primary = a.updatedAt.localeCompare(b.updatedAt);
        break;
      case "created":
        primary = a.createdAt.localeCompare(b.createdAt);
        break;
      case "title":
        // Locale-aware, so "Ångström" sorts where a reader expects rather than
        // after "Z" on its code point.
        primary = a.title.localeCompare(b.title, undefined, {
          sensitivity: "base",
          numeric: true,
        });
        break;
      case "duration":
        // A document with no recording has no duration. Treated as the shortest
        // so that sorting by duration never hides them above the fold — they
        // are the ones most likely to need attention.
        primary =
          (a.latestVersion?.durationMs ?? -1) -
          (b.latestVersion?.durationMs ?? -1);
        break;
    }

    if (primary !== 0) return primary * sign;
    // The tie-break keeps its own direction so that reversing the sort reverses
    // the whole order, rather than leaving tied rows in the same relative place.
    return a.id.localeCompare(b.id) * sign;
  };
};

/**
 * Facets over the owner's whole collection, not the filtered page.
 *
 * Counting the filtered set would make every facet show the count it would have
 * *after* also applying itself — so selecting a tag leaves that tag reading its
 * own count and every other reading zero, and the controls stop being usable
 * for narrowing.
 */
export const facetsOf = (
  documents: readonly DocumentSummary[],
): DocumentFacets => {
  const tags = new Map<string, number>();
  const languages = new Map<string, number>();
  let favoriteCount = 0;

  for (const document of documents) {
    for (const tag of document.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
    for (const code of document.languageCodes) {
      languages.set(code, (languages.get(code) ?? 0) + 1);
    }
    if (document.favorite) favoriteCount += 1;
  }

  return {
    tags: [...tags.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    languages: [...languages.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    favoriteCount,
  };
};

export type LibraryPage = {
  items: DocumentSummary[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  facets: DocumentFacets;
  unfilteredTotal: number;
};

export const queryDocuments = (
  documents: readonly DocumentSummary[],
  query: DocumentQuery,
): LibraryPage => {
  const matched = documents
    .filter((document) => matchesQuery(document, query))
    .sort(compareBy(query.sort, query.direction));

  const page = matched.slice(query.offset, query.offset + query.limit);
  const nextOffset = query.offset + query.limit;

  return {
    items: page,
    total: matched.length,
    offset: query.offset,
    limit: query.limit,
    nextOffset: nextOffset < matched.length ? nextOffset : null,
    facets: facetsOf(documents),
    // Lets the empty state tell "you have no documents" from "nothing matches
    // these filters" — two situations needing completely different advice.
    unfilteredTotal: documents.length,
  };
};
