import type {
  DocumentQuery,
  DocumentSummary,
} from "@readalong/shared/contracts";
import type { VersionCapability } from "@readalong/shared/domain";
import {
  queryDocuments,
  searchKey,
  titleSortKey,
} from "@readalong/shared/library";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { queryLibrary } from "../src/repositories/documents.ts";

/**
 * The library query, checked against the specification it implements.
 *
 * `queryDocuments` in `packages/shared` defines what this endpoint means and
 * was written against an array. `queryLibrary` is the same thing as SQL. Where a
 * behaviour exists in both, the two are run over the same data and compared —
 * that is a real differential check, because `queryDocuments` is pre-existing
 * code with tests of its own and did not learn anything from the SQL.
 *
 * **One honest limit.** The *derivation* of `languageCodes`,
 * `audioVersionCount` and `latestVersion` from a document's recordings has no
 * counterpart to compare against: the mock stored those fields pre-assembled as
 * fixture data, so phase 1 never derived them. Those get explicit expectations
 * written by hand below. Comparing them against a JavaScript restatement of the
 * same derivation would be the mistake the title-sort test made — a check that
 * agrees with itself.
 */

const OWNER = "user_mock_library_check";

/** The fixture, chosen so every filter and sort has something to bite on. */
const FIXTURE = [
  {
    key: "none",
    title: "Chapter 2",
    favorite: false,
    versions: [],
  },
  {
    key: "ready",
    title: "Chapter 10",
    favorite: true,
    versions: [
      {
        capability: "FULL",
        language: "en-US",
        durationMs: 60_000,
        current: true,
      },
    ],
  },
  {
    key: "outdated",
    title: "Le Café de Paris",
    favorite: false,
    versions: [
      {
        capability: "FULL",
        language: "fr-FR",
        durationMs: 30_000,
        current: false,
      },
    ],
  },
  {
    key: "partial",
    title: "Ångström",
    favorite: false,
    versions: [
      {
        capability: "AUDIO_ONLY",
        language: "en-GB",
        durationMs: 90_000,
        current: true,
      },
    ],
  },
  {
    key: "bilingual",
    title: "Dos idiomas",
    favorite: true,
    versions: [
      {
        capability: "FULL",
        language: "es-ES",
        durationMs: 10_000,
        current: true,
      },
      {
        capability: "FULL",
        language: "en-US",
        durationMs: 20_000,
        current: true,
      },
    ],
  },
] as const;

const ids = new Map<string, string>();

/** The same fixture as `DocumentSummary[]`, for `queryDocuments` to work over. */
let expected: DocumentSummary[] = [];

const baseQuery: DocumentQuery = {
  q: undefined,
  language: undefined,
  status: undefined,
  favorite: undefined,
  sort: "updated",
  direction: "desc",
  offset: 0,
  limit: 50,
};

beforeAll(async () => {
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ids.set("owner", owner.id);

  const summaries: DocumentSummary[] = [];

  // Created in order with distinct timestamps, so "newest first" has a single
  // right answer rather than depending on how fast the loop runs.
  for (const [index, entry] of FIXTURE.entries()) {
    const currentText = `${entry.title} body text`;
    const currentTextHash = `${index}`.repeat(64).slice(0, 64);
    const createdAt = new Date(Date.UTC(2026, 0, index + 1));
    // Deliberately a DIFFERENT order from `createdAt`: with the two equal, a
    // `toSummary` or `orderBy` that swapped the columns passed every case in
    // the matrix below. Reversing one against the other makes the sorts
    // distinguishable.
    const updatedAt = new Date(Date.UTC(2026, 1, FIXTURE.length - index));

    const document = await prisma.document.create({
      data: {
        ownerId: owner.id,
        title: entry.title,
        searchKey: searchKey(entry.title),
        titleSortKey: titleSortKey(entry.title),
        currentText,
        currentTextHash,
        codePointCount: [...currentText].length,
        favorite: entry.favorite,
        createdAt,
        updatedAt,
      },
    });
    ids.set(entry.key, document.id);

    const created: {
      id: string;
      capability: VersionCapability;
      languageCode: string;
      durationMs: number;
    }[] = [];

    // ONE snapshot per distinct text, not one per recording. A snapshot IS the
    // text; a version is one voice reading it, so two recordings of the same
    // words share a snapshot. The first version of this fixture made a snapshot
    // per version and was refused by
    // `content_snapshots_document_id_hash_normalization_version_key` — the
    // constraint doing exactly its job, and teaching the data model in the
    // process.
    const snapshotFor = new Map<string, string>();
    const snapshotId = async (hash: string, text: string): Promise<string> => {
      const existing = snapshotFor.get(hash);
      if (existing !== undefined) return existing;
      const snapshot = await prisma.contentSnapshot.create({
        data: {
          documentId: document.id,
          text,
          hash,
          normalizationVersion: 1,
          codePointCount: [...text].length,
          byteCount: Buffer.byteLength(text, "utf8"),
        },
      });
      snapshotFor.set(hash, snapshot.id);
      return snapshot.id;
    };

    for (const [order, version] of entry.versions.entries()) {
      // A version's snapshot either matches the document's current hash or does
      // not; that comparison is the whole of `compatibility`.
      const hash = version.current
        ? currentTextHash
        : `f${index}`.padEnd(64, "0");
      const stored = await prisma.audioVersion.create({
        data: {
          documentId: document.id,
          snapshotId: await snapshotId(
            hash,
            version.current ? currentText : `${currentText} (older)`,
          ),
          capability: version.capability,
          voiceId: "Joanna",
          languageCode: version.language,
          durationMs: version.durationMs,
          sizeBytes: 1_000,
          createdAt: new Date(createdAt.getTime() + order * 1000),
        },
      });
      created.push({
        id: stored.id,
        capability: version.capability,
        languageCode: version.language,
        durationMs: version.durationMs,
      });
    }

    const newest = created.at(-1) ?? null;
    summaries.push({
      id: document.id,
      title: entry.title,
      codePointCount: [...currentText].length,
      languageCodes: [...new Set(created.map((v) => v.languageCode))],
      favorite: entry.favorite,
      audioVersionCount: created.length,
      latestVersion:
        newest === null
          ? null
          : {
              id: newest.id,
              capability: newest.capability,
              compatibility: entry.versions.at(-1)?.current
                ? "CURRENT"
                : "OUTDATED",
              voiceId: "Joanna",
              durationMs: newest.durationMs,
            },
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    });
  }

  expected = summaries;
});

afterAll(async () => {
  // Both identities, by name. Cleanup inside a test body is skipped by the very
  // failure that makes cleaning up matter, and this database is shared with
  // five other apps.
  await prisma.user.deleteMany({
    where: { mockIdentity: { in: [OWNER, `${OWNER}_stranger`] } },
  });
  await prisma.$disconnect();
});

describe("queryLibrary", () => {
  const ownerId = () => ids.get("owner") ?? "";

  it("derives the summary fields a recording implies", async () => {
    // Explicit expectations, not a comparison against a restatement. These are
    // the three fields the mock never derived.
    const page = await queryLibrary(ownerId(), { ...baseQuery, limit: 50 });
    const byId = new Map(page.items.map((item) => [item.id, item]));

    const none = byId.get(ids.get("none") ?? "");
    expect(none?.audioVersionCount).toBe(0);
    expect(none?.languageCodes).toEqual([]);
    expect(none?.latestVersion).toBeNull();

    const bilingual = byId.get(ids.get("bilingual") ?? "");
    expect(bilingual?.audioVersionCount).toBe(2);
    // §7: a document read in two languages belongs under both.
    expect([...(bilingual?.languageCodes ?? [])].sort()).toEqual([
      "en-US",
      "es-ES",
    ]);
    // Newest by created_at, which is the second one written.
    expect(bilingual?.latestVersion?.durationMs).toBe(20_000);

    const outdated = byId.get(ids.get("outdated") ?? "");
    // The hash comparison, which is the whole of `compatibility`.
    expect(outdated?.latestVersion?.compatibility).toBe("OUTDATED");
    expect(byId.get(ids.get("ready") ?? "")?.latestVersion?.compatibility).toBe(
      "CURRENT",
    );
  });

  it("agrees with queryDocuments across every filter and sort", async () => {
    const queries: DocumentQuery[] = [
      baseQuery,
      { ...baseQuery, q: "cafe" },
      { ...baseQuery, q: "CHAPTER" },
      // LIKE metacharacters, which are search text and not a pattern. Measured
      // against the real database before the escape was added: `%` returned the
      // owner's entire library where the spec returns nothing, and `_` matched
      // every title with any character between "a" and "b".
      { ...baseQuery, q: "%" },
      { ...baseQuery, q: "a_b" },
      { ...baseQuery, q: "100%" },
      { ...baseQuery, q: "\\" },
      { ...baseQuery, language: "en-US" },
      { ...baseQuery, language: "es-ES" },
      { ...baseQuery, favorite: true },
      { ...baseQuery, favorite: false },
      { ...baseQuery, status: "none" },
      { ...baseQuery, status: "ready" },
      { ...baseQuery, status: "outdated" },
      { ...baseQuery, status: "partial" },
      { ...baseQuery, sort: "title", direction: "asc" },
      { ...baseQuery, sort: "title", direction: "desc" },
      { ...baseQuery, sort: "created", direction: "asc" },
      { ...baseQuery, sort: "duration", direction: "asc" },
      { ...baseQuery, sort: "duration", direction: "desc" },
      { ...baseQuery, limit: 2 },
      { ...baseQuery, offset: 2, limit: 2 },
      { ...baseQuery, offset: 99 },
    ];

    const disagreements: string[] = [];

    for (const query of queries) {
      const fromSql = await queryLibrary(ownerId(), query);
      const fromSpec = queryDocuments(expected, query);
      const label = JSON.stringify({
        q: query.q,
        language: query.language,
        status: query.status,
        favorite: query.favorite,
        sort: query.sort,
        direction: query.direction,
        offset: query.offset,
        limit: query.limit,
      });

      if (
        JSON.stringify(fromSql.items.map((item) => item.id)) !==
        JSON.stringify(fromSpec.items.map((item) => item.id))
      ) {
        disagreements.push(
          `${label}\n    sql:  ${fromSql.items.map((i) => i.title).join(", ")}\n    spec: ${fromSpec.items.map((i) => i.title).join(", ")}`,
        );
      }
      if (fromSql.total !== fromSpec.total) {
        disagreements.push(
          `${label} total: sql ${fromSql.total}, spec ${fromSpec.total}`,
        );
      }
      if (fromSql.nextOffset !== fromSpec.nextOffset) {
        disagreements.push(
          `${label} nextOffset: sql ${fromSql.nextOffset}, spec ${fromSpec.nextOffset}`,
        );
      }
    }

    expect(disagreements.join("\n  ")).toBe("");
  });

  it("counts facets over the whole collection, not the filtered page", async () => {
    // Counting the filtered set would make a selected language show its own
    // count and every other zero, which stops the control being usable for
    // narrowing.
    const filtered = await queryLibrary(ownerId(), {
      ...baseQuery,
      language: "es-ES",
    });

    expect(filtered.items).toHaveLength(1);
    expect(filtered.facets).toEqual(queryDocuments(expected, baseQuery).facets);
    expect(filtered.unfilteredTotal).toBe(FIXTURE.length);
  });

  it("shows one owner nothing of another's", async () => {
    // The assertion that fails if the owner filter is dropped. A test showing
    // the owner can read their own documents passes with it deleted.
    const stranger = await prisma.user.upsert({
      where: { mockIdentity: `${OWNER}_stranger` },
      update: { allowlisted: true },
      create: { mockIdentity: `${OWNER}_stranger`, allowlisted: true },
    });

    try {
      const page = await queryLibrary(stranger.id, baseQuery);
      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
      expect(page.unfilteredTotal).toBe(0);
    } finally {
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  });
});
