import { describe, expect, it } from "vitest";
import { documentQuerySchema, type DocumentSummary } from "../contracts/index";
import { facetsOf, queryDocuments, statusOf } from "./query";

/**
 * These are the specification of what `GET /api/v1/documents` means. The mock
 * implements it today and PostgreSQL implements it from M05; both have to agree
 * with this file, which is why it lives in `shared` rather than beside the
 * handler.
 */

const doc = (
  over: Partial<DocumentSummary> & { id: string },
): DocumentSummary => ({
  title: "Untitled",
  codePointCount: 100,
  languageCodes: [],
  tags: [],
  favorite: false,
  audioVersionCount: 0,
  latestVersion: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

const version = (
  over: Partial<NonNullable<DocumentSummary["latestVersion"]>> = {},
): NonNullable<DocumentSummary["latestVersion"]> => ({
  id: "ver_1",
  capability: "FULL",
  compatibility: "CURRENT",
  voiceId: "Joanna",
  durationMs: 60_000,
  ...over,
});

const q = (over: Record<string, unknown> = {}) =>
  documentQuerySchema.parse(over);

const idsOf = (
  documents: DocumentSummary[],
  over: Record<string, unknown> = {},
) => queryDocuments(documents, q(over)).items.map((item) => item.id);

describe("status", () => {
  it("reports outdated ahead of capability", () => {
    // A complete recording whose text has since been edited is misleading in a
    // way a partial-but-current one is not, so that is the status shown — and
    // the badges use the same order, which is why they cannot disagree.
    expect(
      statusOf(
        doc({
          id: "a",
          latestVersion: version({
            capability: "FULL",
            compatibility: "OUTDATED",
          }),
        }),
      ),
    ).toBe("outdated");
  });

  it("distinguishes the four states", () => {
    expect(statusOf(doc({ id: "a" }))).toBe("none");
    expect(statusOf(doc({ id: "b", latestVersion: version() }))).toBe("ready");
    expect(
      statusOf(
        doc({ id: "c", latestVersion: version({ capability: "AUDIO_ONLY" }) }),
      ),
    ).toBe("partial");
    expect(
      statusOf(
        doc({ id: "d", latestVersion: version({ capability: "MARKS_ONLY" }) }),
      ),
    ).toBe("partial");
  });
});

describe("title search", () => {
  const library = [
    doc({ id: "a", title: "Café notes" }),
    doc({ id: "b", title: "Coffee notes" }),
    doc({ id: "c", title: "Tea" }),
  ];

  it("ignores accents", () => {
    // The bug: requiring the accent to be typed. This product is for language
    // learners, so a library full of accented titles is the normal case and
    // typing "cafe" has to find "Café".
    expect(idsOf(library, { q: "cafe" })).toEqual(["a"]);
  });

  it("ignores case", () => {
    expect(idsOf(library, { q: "COFFEE" })).toEqual(["b"]);
  });

  it("matches a substring anywhere in the title", () => {
    expect(idsOf(library, { q: "notes" }).sort()).toEqual(["a", "b"]);
  });

  it("returns nothing rather than everything for no match", () => {
    // The failure mode where an unmatched filter is ignored: the user searches,
    // sees the whole library, and concludes search is broken.
    expect(idsOf(library, { q: "zzz" })).toEqual([]);
  });
});

describe("filters", () => {
  const library = [
    doc({
      id: "a",
      tags: ["work", "study"],
      languageCodes: ["en-US"],
      favorite: true,
    }),
    doc({ id: "b", tags: ["work"], languageCodes: ["es-ES"] }),
    doc({ id: "c", tags: ["study"], languageCodes: ["en-US", "es-ES"] }),
  ];

  it("narrows on every selected tag, not any", () => {
    // Tags have to narrow or selecting a second one is merely a different view
    // rather than a more specific one.
    expect(idsOf(library, { tags: ["work"] }).sort()).toEqual(["a", "b"]);
    expect(idsOf(library, { tags: ["work", "study"] })).toEqual(["a"]);
  });

  it("matches a document with the language on any version", () => {
    // FEATURE_ARCHITECTURE §7: a document read in two languages belongs under
    // both.
    expect(idsOf(library, { language: "es-ES" }).sort()).toEqual(["b", "c"]);
  });

  it("filters favourites in both directions", () => {
    expect(idsOf(library, { favorite: true })).toEqual(["a"]);
    expect(idsOf(library, { favorite: false }).sort()).toEqual(["b", "c"]);
  });

  it("combines filters", () => {
    expect(idsOf(library, { tags: ["study"], language: "es-ES" })).toEqual([
      "c",
    ]);
  });
});

describe("sorting", () => {
  it("breaks ties on id so pages cannot overlap", () => {
    // The bug this exists for: two documents share `updatedAt`, their relative
    // order is undefined, and between the request for rows 0–1 and the request
    // for rows 2–3 they swap — so one appears on both pages and the other on
    // neither. Bulk imports give every document the same second, so this is not
    // exotic.
    const tied = [
      doc({ id: "b", updatedAt: "2026-12-05T00:00:00.000Z" }),
      doc({ id: "a", updatedAt: "2026-12-05T00:00:00.000Z" }),
      doc({ id: "c", updatedAt: "2026-12-05T00:00:00.000Z" }),
    ];

    const firstPage = idsOf(tied, { limit: 2, offset: 0 });
    const secondPage = idsOf(tied, { limit: 2, offset: 2 });

    expect([...firstPage, ...secondPage]).toEqual(["c", "b", "a"]);
    // No id appears twice across the two pages.
    expect(new Set([...firstPage, ...secondPage]).size).toBe(3);
  });

  it("sorts titles the way a reader expects, not by code point", () => {
    const library = [
      doc({ id: "a", title: "Zebra" }),
      doc({ id: "b", title: "Ångström" }),
      doc({ id: "c", title: "apple" }),
    ];
    // Code-point order would be "Zebra", "Ångström", "apple" — capitals before
    // lowercase, and the ringed A at U+00C5 after both. Locale collation with
    // base sensitivity compares "angstrom" against "apple" and "zebra", so the
    // expected order is Ångström, apple, Zebra.
    expect(idsOf(library, { sort: "title", direction: "asc" })).toEqual([
      "b",
      "c",
      "a",
    ]);

    // And the code-point order it is not: a plain `<` comparison on these
    // titles puts "Zebra" first, which is the bug being avoided.
    const byCodePoint = [...library]
      .sort((x, y) => (x.title < y.title ? -1 : 1))
      .map((document) => document.id);
    expect(byCodePoint).toEqual(["a", "c", "b"]);
  });

  it("puts documents with no recording first when sorting by duration", () => {
    // They sort as shorter than the shortest recording, so sorting by duration
    // never buries the documents most likely to need attention.
    const library = [
      doc({ id: "a", latestVersion: version({ durationMs: 60_000 }) }),
      doc({ id: "b" }),
      doc({ id: "c", latestVersion: version({ durationMs: 10_000 }) }),
    ];
    expect(idsOf(library, { sort: "duration", direction: "asc" })).toEqual([
      "b",
      "c",
      "a",
    ]);
  });

  it("reverses the whole order including ties", () => {
    const tied = [
      doc({ id: "a", updatedAt: "2026-12-05T00:00:00.000Z" }),
      doc({ id: "b", updatedAt: "2026-12-05T00:00:00.000Z" }),
    ];
    expect(idsOf(tied, { direction: "asc" })).toEqual(["a", "b"]);
    expect(idsOf(tied, { direction: "desc" })).toEqual(["b", "a"]);
  });
});

describe("pagination", () => {
  const library = Array.from({ length: 25 }, (_unused, index) =>
    doc({
      id: `doc_${index.toString().padStart(2, "0")}`,
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
    }),
  );

  it("reports the filtered total, not the collection size", () => {
    const page = queryDocuments(library, q({ limit: 10 }));
    expect(page.total).toBe(25);
    expect(page.items).toHaveLength(10);
  });

  it("ends with a null nextOffset rather than an absent one", () => {
    // Absent and null read the same in JavaScript and differently in a schema.
    // An exhausted page and a malformed one have to be distinguishable.
    expect(
      queryDocuments(library, q({ offset: 20, limit: 10 })).nextOffset,
    ).toBe(null);
    expect(
      queryDocuments(library, q({ offset: 0, limit: 10 })).nextOffset,
    ).toBe(10);
  });

  it("returns an empty page past the end rather than failing", () => {
    const page = queryDocuments(library, q({ offset: 500 }));
    expect(page.items).toEqual([]);
    expect(page.total).toBe(25);
  });

  it("counts the filtered set for pagination", () => {
    const tagged = library.map((document, index) =>
      index < 3 ? { ...document, tags: ["rare"] } : document,
    );
    const page = queryDocuments(tagged, q({ tags: ["rare"] }));
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBe(null);
  });
});

describe("facets and empty states", () => {
  const library = [
    doc({ id: "a", tags: ["work"], languageCodes: ["en-US"], favorite: true }),
    doc({ id: "b", tags: ["work", "study"], languageCodes: ["en-US"] }),
    doc({ id: "c", tags: ["study"], languageCodes: ["es-ES"] }),
  ];

  it("counts facets over the whole collection, not the filtered page", () => {
    // Counting the filtered set makes each facet report the count it would have
    // after also applying itself: the selected tag reads its own count and
    // every other reads zero, so the controls stop being usable for narrowing.
    const page = queryDocuments(library, q({ tags: ["work"] }));

    expect(page.items).toHaveLength(2);
    expect(page.facets.tags).toEqual([
      { name: "study", count: 2 },
      { name: "work", count: 2 },
    ]);
    expect(page.facets.favoriteCount).toBe(1);
  });

  it("distinguishes an empty library from an empty result", () => {
    // Two situations needing completely different advice: "create something"
    // versus "clear your filters".
    const noMatches = queryDocuments(library, q({ q: "nothing matches" }));
    expect(noMatches.total).toBe(0);
    expect(noMatches.unfilteredTotal).toBe(3);

    const noDocuments = queryDocuments([], q());
    expect(noDocuments.total).toBe(0);
    expect(noDocuments.unfilteredTotal).toBe(0);
  });

  it("orders facets by count then name, so they do not reshuffle", () => {
    expect(facetsOf(library).tags.map((tag) => tag.name)).toEqual([
      "study",
      "work",
    ]);
  });
});

describe("defaults", () => {
  it("treats an empty query as the unfiltered view", () => {
    // An empty query string and a fully-specified one that matches the defaults
    // must behave identically, because the filters live in the URL and a shared
    // link has to reproduce the view.
    const library = [doc({ id: "a" }), doc({ id: "b" })];
    expect(idsOf(library)).toEqual(
      idsOf(library, { sort: "updated", direction: "desc" }),
    );
  });
});
