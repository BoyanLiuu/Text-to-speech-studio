import type {
  AudioVersion,
  DocumentQuery,
  DocumentSummary,
  ReaderBundle,
} from "@readalong/shared/contracts";
import {
  VERSION_CAPABILITIES,
  type AssetType,
  type VersionCapability,
} from "@readalong/shared/domain";
import {
  facetsOf,
  searchKey,
  type LibraryPage,
} from "@readalong/shared/library";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

/**
 * The library, as SQL.
 *
 * `queryDocuments` in `packages/shared` is the specification of what this
 * endpoint means, and it was written against an in-memory array. Three of its
 * rules do not survive the move unchanged, and each is answered here:
 *
 *  - **Search and title order** compare the stored `search_key` and
 *    `title_sort_key`, both written by `packages/shared` and both
 *    `COLLATE "C"`, so the database and the browser cannot disagree about what
 *    matches or what sorts first.
 *  - **Status** is not a column. It is derived from the newest recording and
 *    from whether that recording's snapshot is still the document's current
 *    text, so filtering by it needs the join below rather than a `WHERE` on a
 *    field.
 *  - **Facets** count the owner's whole collection, not the filtered page —
 *    otherwise selecting a language leaves it showing its own count and every
 *    other reading zero, and the control stops being usable for narrowing.
 *
 * ### What the mock never had to decide
 *
 * The mock stores `DocumentSummary` records with `languageCodes`,
 * `audioVersionCount` and `latestVersion` already filled in, as fixture data.
 * Nothing in phase 1 ever derived them, so three questions were open and are
 * settled here:
 *
 *  - **"Latest" is newest by `created_at`, with the id as tie-break.** The same
 *    ordering the rest of the project uses, for the same reason: two recordings
 *    made in the same millisecond must not swap places between requests.
 *  - **A version being deleted still counts.** §4 keeps it "listed and unusable
 *    until removal is confirmed", because the quota is released only after the
 *    delete is verified. A count that dropped the moment deletion began would
 *    claim space had been freed that may not have been.
 *  - **`languageCodes` is the distinct set across all of a document's
 *    recordings**, not the newest one's. §7 wants a document read in English and
 *    Spanish to appear under both.
 */

/**
 * A search term as a LIKE *literal*, with the pattern language escaped out.
 *
 * `searchKey` folds case and accents and leaves `%`, `_` and `\` untouched,
 * so an unescaped needle makes the user's query a pattern: measured against the
 * real database, `?q=%` returned the owner's entire library where the
 * specification returns nothing, and `?q=a_b` matched `a-b`, `a b` and `axb`.
 * The spec is `String.includes`, which has no pattern language at all — so this
 * was the two implementations answering the same URL differently, which is the
 * one thing this slice exists to prevent.
 *
 * The backslash goes first, or escaping the others would escape its escape.
 * Paired with `ESCAPE '\\'` at the call site, because Postgres's default
 * escape character is already backslash but saying so makes the pairing
 * explicit rather than inherited.
 */
const likeLiteral = (value: string): string =>
  value.replace(/\\/gu, "\\\\").replace(/[%_]/gu, (char) => `\\${char}`);

/** One row of the library query, before it becomes a DTO. */
type LibraryRow = {
  readonly id: string;
  readonly title: string;
  readonly code_point_count: number;
  readonly favorite: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly language_codes: string[];
  readonly audio_version_count: bigint;
  readonly latest_version_id: string | null;
  readonly latest_capability: string | null;
  readonly latest_voice_id: string | null;
  readonly latest_duration_ms: number | null;
  /** Whether the newest recording's snapshot is still the current text. */
  readonly latest_is_current: boolean | null;
};

/**
 * A capability the domain recognises, or a loud failure.
 *
 * The column carries a CHECK against the same four values, so this cannot fire
 * unless the constraint and the enum have drifted — which they had, silently,
 * until a migration widened the CHECK from two values to four. Throwing here
 * makes the next such drift a 500 in a route handler rather than a cast that
 * hands the UI a word it does not know.
 */
const capabilityOf = (value: string | null): VersionCapability => {
  const known = VERSION_CAPABILITIES.find((candidate) => candidate === value);
  if (known === undefined) {
    throw new Error(
      `audio_versions.capability holds an unknown value: ${value}`,
    );
  }
  return known;
};

const toSummary = (row: LibraryRow): DocumentSummary => ({
  id: row.id,
  title: row.title,
  codePointCount: row.code_point_count,
  languageCodes: row.language_codes,
  favorite: row.favorite,
  // `bigint` from `count(*)`, and the DTO wants a number. Safe here in a way a
  // blanket cast would not be: it is a count of one owner's documents.
  audioVersionCount: Number(row.audio_version_count),
  latestVersion:
    row.latest_version_id === null
      ? null
      : {
          id: row.latest_version_id,
          capability: capabilityOf(row.latest_capability),
          compatibility:
            row.latest_is_current === true ? "CURRENT" : "OUTDATED",
          voiceId: row.latest_voice_id ?? "",
          durationMs: row.latest_duration_ms,
        },
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

/**
 * `ORDER BY` for the requested key, always with the id as tie-break.
 *
 * Built from a closed set rather than interpolated: `sort` and `direction` are
 * already constrained by `documentQuerySchema`, and building SQL from request
 * values is a habit that outlives the validation that made it safe.
 */
const orderBy = (
  sort: DocumentQuery["sort"],
  direction: DocumentQuery["direction"],
): Prisma.Sql => {
  const descending = direction === "desc";

  // The tie-break keeps the requested direction, so reversing the sort reverses
  // the whole order rather than leaving tied rows in the same relative place.
  const tie = descending ? Prisma.sql`d.id DESC` : Prisma.sql`d.id ASC`;

  switch (sort) {
    case "created":
      return descending
        ? Prisma.sql`ORDER BY d.created_at DESC, ${tie}`
        : Prisma.sql`ORDER BY d.created_at ASC, ${tie}`;
    case "title":
      return descending
        ? Prisma.sql`ORDER BY d.title_sort_key DESC, ${tie}`
        : Prisma.sql`ORDER BY d.title_sort_key ASC, ${tie}`;
    case "duration":
      // A document with no recording has no duration, and is treated as the
      // shortest so that sorting by duration never hides it above the fold —
      // those are the ones most likely to need attention. `-1` is the same
      // stand-in `compareBy` uses.
      return descending
        ? Prisma.sql`ORDER BY COALESCE(latest.duration_ms, -1) DESC, ${tie}`
        : Prisma.sql`ORDER BY COALESCE(latest.duration_ms, -1) ASC, ${tie}`;
    case "updated":
      return descending
        ? Prisma.sql`ORDER BY d.updated_at DESC, ${tie}`
        : Prisma.sql`ORDER BY d.updated_at ASC, ${tie}`;
  }
};

/**
 * The joins that make a document row into a `DocumentSummary`.
 *
 * Shared with the by-id lookup below rather than written twice. A second
 * derivation is a second answer to "what does this document look like", which is
 * the mistake `PATCH` made by inventing a partial shape of its own.
 */
const summaryJoins = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT v.id, v.capability, v.voice_id, v.duration_ms,
           (s.hash = d.current_text_hash) AS is_current
    FROM "text_to_speech_studio"."audio_versions" v
    JOIN "text_to_speech_studio"."content_snapshots" s ON s.id = v.snapshot_id
    WHERE v.document_id = d.id
    ORDER BY v.created_at DESC, v.id DESC
    LIMIT 1
  ) latest ON TRUE
  LEFT JOIN LATERAL (
    SELECT ARRAY_AGG(DISTINCT v.language_code) AS codes, COUNT(*) AS n
    FROM "text_to_speech_studio"."audio_versions" v
    WHERE v.document_id = d.id
  ) agg ON TRUE
`;

const summaryColumns = Prisma.sql`
  d.id,
  d.title,
  d.code_point_count,
  d.favorite,
  d.created_at,
  d.updated_at,
  latest.id          AS latest_version_id,
  latest.capability  AS latest_capability,
  latest.voice_id    AS latest_voice_id,
  latest.duration_ms AS latest_duration_ms,
  latest.is_current  AS latest_is_current,
  COALESCE(agg.codes, ARRAY[]::text[]) AS language_codes,
  COALESCE(agg.n, 0)                   AS audio_version_count
`;

/**
 * One document, as the library would show it.
 *
 * Exists because `PATCH` has to answer a full `DocumentSummary`: the client
 * parses the response with that schema and the mock returns it, so a partial
 * body fails `safeParse` and the UI reports a failure for a write that
 * committed. Owner-scoped, so a stranger gets `null` and the route answers
 * NOT_FOUND.
 */
export const findDocumentSummary = async (
  ownerId: string,
  documentId: string,
): Promise<DocumentSummary | null> => {
  const rows = await prisma.$queryRaw<LibraryRow[]>`
    WITH scoped AS (
      SELECT d.*
      FROM "text_to_speech_studio"."documents" d
      WHERE d.id = ${documentId}::uuid
        AND d.owner_id = ${ownerId}::uuid
        AND d.deleted_at IS NULL
    )
    SELECT ${summaryColumns}
    FROM scoped d
    ${summaryJoins}
  `;

  const row = rows[0];
  return row === undefined ? null : toSummary(row);
};

/**
 * This owner's documents, most recently edited first.
 *
 * The dashboard's two lists, which want documents without any of the library's
 * filtering. Built from the same `summaryColumns` and `summaryJoins` as the
 * library rather than a lighter query of its own: a second derivation is a
 * second answer to "what does this document look like", and the dashboard
 * showing a different `latestVersion` than the library for the same document is
 * exactly the drift this slice exists to stop.
 *
 * That argument holds only where the caller renders a document the way the
 * library does. The usage page does not — it needs an id and a title — so it
 * reads `listDocumentTitles` instead rather than paying for joins it discards.
 *
 * `limit` is optional because the two callers differ: the recents strip wants
 * the newest four, the favourites strip wants all of them.
 */
export const listDocumentSummaries = async (
  ownerId: string,
  options: { favorite?: boolean; limit?: number } = {},
): Promise<DocumentSummary[]> => {
  const favorite =
    options.favorite === undefined
      ? Prisma.empty
      : Prisma.sql`AND d.favorite = ${options.favorite}`;

  const limit =
    options.limit === undefined
      ? Prisma.empty
      : Prisma.sql`LIMIT ${options.limit}`;

  const rows = await prisma.$queryRaw<LibraryRow[]>`
    WITH scoped AS (
      SELECT d.*
      FROM "text_to_speech_studio"."documents" d
      WHERE d.owner_id = ${ownerId}::uuid AND d.deleted_at IS NULL
    )
    SELECT ${summaryColumns}
    FROM scoped d
    ${summaryJoins}
    WHERE TRUE ${favorite}
    ORDER BY d.updated_at DESC, d.id DESC
    ${limit}
  `;

  return rows.map(toSummary);
};

/**
 * Just the ids and titles, for the usage page's storage breakdown.
 *
 * `deriveStorageBreakdown` wants nothing else from a document — it builds an
 * `id → title` map and reads the bytes off the version rows. Routing that
 * through `listDocumentSummaries` worked and cost a lateral join per document to
 * compute a `latestVersion`, a language set and a recording count that were then
 * thrown away, on the page that already reads every version the owner has.
 */
export const listDocumentTitles = (
  ownerId: string,
): Promise<{ id: string; title: string }[]> =>
  prisma.document.findMany({
    where: { ownerId, deletedAt: null },
    select: { id: true, title: true },
  });

/** How many documents this owner has. The dashboard's figure. */
export const countDocuments = (ownerId: string): Promise<number> =>
  prisma.document.count({ where: { ownerId, deletedAt: null } });

/**
 * Every recording this owner holds, for the usage page's storage breakdown.
 *
 * Scoped to live documents, which is the same `where` `readUsageSummary` sums
 * over — deliberately, because the page shows both and a reader cannot be given
 * a "Used" headline its own breakdown contradicts. Deleting a document releases
 * its bytes (`deleteDocument` reports them released and the soft-delete takes
 * them out of the quota sum), so including the tombstoned rows here would list
 * bytes as occupied that the figure above them has already given back.
 *
 * The orphan fields `deriveStorageBreakdown` fills therefore come back empty
 * from this backend, and that is accurate rather than unimplemented: a
 * soft-deleted document's version rows are a record, not an asset nobody is
 * tracking. Orphans become real at M09, when the objects in storage outlive the
 * row and a reaper is the only thing that removes them — then this read widens
 * and §4's "never pretend bytes do not exist" has something to describe.
 *
 * Versions marked `deleting` ARE included, like everywhere else: §4 releases the
 * quota only once removal is confirmed.
 */
export const listOwnerVersions = (ownerId: string): Promise<AudioVersion[]> =>
  listVersions({ document: { ownerId, deletedAt: null } });

export const queryLibrary = async (
  ownerId: string,
  query: DocumentQuery,
): Promise<LibraryPage> => {
  // Every row of this query is scoped to one owner, in both the page and the
  // facets. The filter is the authorization, and it is repeated rather than
  // factored out so that no path can be written that omits it.
  const owner = Prisma.sql`d.owner_id = ${ownerId}::uuid AND d.deleted_at IS NULL`;

  const search =
    query.q === undefined || query.q.length === 0
      ? Prisma.empty
      : // BOTH sides folded, which is the whole point. The column holds
        // `searchKey(title)`; comparing a raw term against it means "CHAPTER"
        // matches nothing while "chapter" matches — caught by the differential
        // check, which is the bug this design exists to prevent and which the
        // first version of this line reintroduced by folding only the haystack.
        //
        // `contains` rather than a prefix match, per §7.
        Prisma.sql`AND d.search_key LIKE ${`%${likeLiteral(searchKey(query.q))}%`} ESCAPE '\\'`;

  const favorite =
    query.favorite === undefined
      ? Prisma.empty
      : Prisma.sql`AND d.favorite = ${query.favorite}`;

  const language =
    query.language === undefined || query.language.length === 0
      ? Prisma.empty
      : // "Matches a document with ANY version in this language" (§7).
        Prisma.sql`AND EXISTS (
          SELECT 1 FROM "text_to_speech_studio"."audio_versions" v
          WHERE v.document_id = d.id AND v.language_code = ${query.language}
        )`;

  const status =
    query.status === undefined
      ? Prisma.empty
      : // `statusOf`'s order, and the order matters: outdated is checked before
        // capability because a complete recording of text that has since been
        // edited is misleading in a way a partial-but-current one is not.
        Prisma.sql`AND (
          CASE
            WHEN latest.id IS NULL THEN 'none'
            WHEN latest.is_current IS NOT TRUE THEN 'outdated'
            WHEN latest.capability = 'FULL' THEN 'ready'
            ELSE 'partial'
          END
        ) = ${query.status}`;

  /**
   * The joins and filters, composed once and used by both queries below.
   *
   * There are two, because `total` cannot ride on the paged rows. The first
   * version took it from `COUNT(*) OVER ()`, which is evaluated before `LIMIT`
   * and is therefore correct — and is carried *by a row*, so paging past the end
   * returns none and the count came back 0 while the spec said 5. A reader on
   * the last page saw "no documents" instead of "you are past the end".
   *
   * Sharing the fragments rather than writing the filter twice: two copies of
   * "what matches" is how a count stops agreeing with the page it counts.
   */
  const from = Prisma.sql`
    FROM scoped d
    ${summaryJoins}
    WHERE TRUE ${search} ${favorite} ${language} ${status}
  `;

  const scoped = Prisma.sql`
    WITH scoped AS (
      SELECT d.*
      FROM "text_to_speech_studio"."documents" d
      WHERE ${owner}
    )
  `;

  // The four reads below are mutually independent, and awaiting them in
  // sequence costs four round trips to a pooler in another region — measured at
  // roughly 300 ms each, which is most of a library page. `Promise.all` makes it
  // one wait; `DATABASE_POOL_MAX` is 5, so the pool has room.
  const countQuery = prisma.$queryRaw<{ total: bigint }[]>`
    ${scoped}
    SELECT COUNT(*) AS total ${from}
  `;

  const pageQuery = prisma.$queryRaw<LibraryRow[]>`
    ${scoped}
    SELECT ${summaryColumns}
    ${from}
    ${orderBy(query.sort, query.direction)}
    LIMIT ${query.limit} OFFSET ${query.offset}
  `;

  const [counted, rows, facets, unfilteredTotal] = await Promise.all([
    countQuery,
    pageQuery,
    libraryFacets(ownerId),
    // The same figure the dashboard shows, from the same function: "how many
    // documents does this owner have" had two copies, and a filtered library
    // page reporting a different total than the dashboard beside it is the kind
    // of disagreement nobody reads as a bug.
    countDocuments(ownerId),
  ]);

  const total = Number(counted[0]?.total ?? 0);

  return {
    items: rows.map(toSummary),
    total,
    offset: query.offset,
    limit: query.limit,
    nextOffset:
      query.offset + query.limit < total ? query.offset + query.limit : null,
    facets,
    unfilteredTotal,
  };
};

/**
 * Facets over the owner's whole collection.
 *
 * A separate query on purpose, and `facetsOf` from `packages/shared` does the
 * counting: the ordering rule ("by count, then code") is part of what the
 * endpoint means, and a second implementation in SQL would be a second answer.
 * The cost is reading one row per document, which is what counting them
 * requires anyway.
 */
const libraryFacets = async (ownerId: string) => {
  // One row per document, which is what the previous comment claimed and the
  // previous query did not do: a nested `versions: { select: … }` makes Prisma
  // fetch every version row of every document, so an owner with 500 documents
  // and four recordings each read 2 000 rows to count languages. Aggregating in
  // SQL returns 500.
  //
  // `facetsOf` still does the counting, because the ordering rule — by count,
  // then by code — is part of what the endpoint means, and a second
  // implementation in SQL would be a second answer.
  const rows = await prisma.$queryRaw<
    { favorite: boolean; language_codes: string[] }[]
  >`
    SELECT
      d.favorite,
      COALESCE(ARRAY_AGG(DISTINCT v.language_code)
                 FILTER (WHERE v.language_code IS NOT NULL),
               ARRAY[]::text[]) AS language_codes
    FROM "text_to_speech_studio"."documents" d
    LEFT JOIN "text_to_speech_studio"."audio_versions" v ON v.document_id = d.id
    WHERE d.owner_id = ${ownerId}::uuid AND d.deleted_at IS NULL
    GROUP BY d.id, d.favorite
  `;

  return facetsOf(
    rows.map((row) => ({
      favorite: row.favorite,
      languageCodes: row.language_codes,
    })),
  );
};

/**
 * A document's stored canonical text, for generation.
 *
 * Returned rather than trusted from a request body: the hash that binds a
 * recording to exact words is recomputed by the caller from *this* text, and the
 * text is whatever the database holds. Owner-scoped like every other read.
 */
export const readDocumentText = async (
  ownerId: string,
  documentId: string,
): Promise<{ canonicalText: string; hash: string } | null> => {
  const document = await prisma.document.findFirst({
    where: { id: documentId, ownerId, deletedAt: null },
    select: { currentText: true, currentTextHash: true },
  });
  return document === null
    ? null
    : {
        canonicalText: document.currentText,
        // The stored hash, for the detail response. Generation recomputes it
        // from the text rather than using this one — a stored hash is a claim
        // about the text, and the thing that binds a recording to exact words
        // should not be taken on a claim.
        hash: document.currentTextHash,
      };
};

/**
 * One row, as the API's `AudioVersion`.
 *
 * Shared by the document's version list and the reader bundle, which had it
 * twice. The duplication that costs something is `compatibility`: changing the
 * rule in one place leaves the document page and the reader disagreeing about
 * whether the same recording matches the current text — the D011 failure the
 * comment inside it argues against.
 */
const toAudioVersion = (row: {
  id: string;
  documentId: string;
  snapshotId: string;
  capability: string;
  voiceId: string;
  languageCode: string;
  durationMs: number | null;
  sizeBytes: number;
  deleting: boolean;
  createdAt: Date;
  snapshot: { hash: string };
  document: { currentTextHash: string };
}): AudioVersion => ({
  id: row.id,
  documentId: row.documentId,
  snapshotId: row.snapshotId,
  snapshotHash: row.snapshot.hash,
  capability: capabilityOf(row.capability),
  // Derived, not stored: the comparison of this recording's snapshot with the
  // document's current text. Storing it would make every edit rewrite every
  // version, and a missed write would leave a recording claiming to match text
  // it does not.
  compatibility:
    row.snapshot.hash === row.document.currentTextHash ? "CURRENT" : "OUTDATED",
  voiceId: row.voiceId,
  languageCode: row.languageCode,
  durationMs: row.durationMs,
  sizeBytes: row.sizeBytes,
  deleting: row.deleting,
  createdAt: row.createdAt.toISOString(),
});

/**
 * Recordings as the API sees them, newest first, for whatever `where` selects.
 *
 * One definition of the read, because the two callers differ only in their
 * filter: `toAudioVersion` needs a specific `include` — the snapshot's hash and
 * the document's current hash, which is what `compatibility` compares — and a
 * second copy of it is a second place for that pairing to be got wrong.
 *
 * Private. Every exported caller supplies the owner filter itself, so no `where`
 * reaches here without one.
 */
const listVersions = async (
  where: Prisma.AudioVersionWhereInput,
): Promise<AudioVersion[]> => {
  const rows = await prisma.audioVersion.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      snapshot: { select: { hash: true } },
      document: { select: { currentTextHash: true } },
    },
  });

  return rows.map(toAudioVersion);
};

/**
 * A document's recordings, newest first.
 *
 * Includes versions being deleted: §4 keeps one "listed and unusable until
 * removal is confirmed", because the quota is released only after the delete is
 * verified and a row that vanished optimistically would claim freed space that
 * may still be occupied.
 */
export const listVersionsForDocument = (
  ownerId: string,
  documentId: string,
): Promise<AudioVersion[]> =>
  listVersions({ documentId, document: { ownerId, deletedAt: null } });

/**
 * Everything the reader needs for one recording.
 *
 * Two things differ from the mock, in opposite directions.
 *
 * `snapshotIsExact` is **true** here, always. The contract's comment says
 * "false for everything but the committed fixture, because phase 1 stores no
 * snapshots" — and the real backend does: admission creates a `ContentSnapshot`
 * for the exact text it is synthesizing, so this serves the genuine words rather
 * than the document's current text standing in for them. The first thing in this
 * milestone the real API can claim and the mock cannot.
 *
 * `audioUrl` and `marksUrl` point at this app's own asset route while the files
 * live on the filesystem. At M09 they become short-lived presigned S3 URLs and
 * the browser fetches them directly — ARCHITECTURE.md §1 is explicit that the
 * "web never proxies audio", so the route they currently point at is a local
 * stand-in for a signed URL and not the shape this ends in.
 *
 * `synthetic` is **true**, because it is. The local provider is macOS `say`, not
 * Polly: real speech with measured timings, and still a development fixture. The
 * flag exists so the reader can say so rather than presenting it as provider
 * output, which is the same claim the bundled demo's manifest makes.
 *
 * `unavailable` distinguishes the three states the reader must tell apart: no
 * assets yet (the worker has not finished), assets being removed, and a
 * recording it can actually open. It is null only in the last case.
 */
/**
 * What this returns is NOT a `ReaderBundle`.
 *
 * It carries filenames where the bundle carries URLs, because signing needs
 * `ASSET_URL_SECRET` and a repository that imported the signer would make every
 * route in the app refuse to start without a secret only the reader needs. The
 * route turns the two filenames into signed URLs and the result is a bundle.
 *
 * Spelled as its own type rather than left as `ReaderBundle`. It typechecked
 * that way — both fields are strings — which is exactly the problem: the
 * signature asserted a shape the value did not have, and the only thing making
 * it true was a caller remembering to. "A cast asserts a shape that nothing
 * verified" applies to a declared return type just as much.
 */
export type UnsignedReaderBundle = Omit<
  ReaderBundle,
  "audioUrl" | "marksUrl"
> & {
  /** Stored filename, e.g. `audio.m4a`, or null when there is no such asset. */
  /**
   * Storage keys, not filenames.
   *
   * It was the filename — the key's last segment — which the route turned back
   * into a URL of its own. A presigned S3 URL needs the whole key, and the
   * owner and job segments cannot be reconstructed from the filename. So the
   * key travels and the filename is derived where a filename is what is wanted,
   * rather than the other way round.
   */
  readonly audioKey: string | null;
  readonly marksKey: string | null;
};

export const readReaderBundle = async (
  ownerId: string,
  versionId: string,
): Promise<UnsignedReaderBundle | null> => {
  const version = await prisma.audioVersion.findFirst({
    where: { id: versionId, document: { ownerId, deletedAt: null } },
    include: {
      snapshot: { select: { id: true, text: true, hash: true } },
      document: { select: { id: true, title: true, currentTextHash: true } },
      assets: { select: { type: true, storageKey: true, state: true } },
    },
  });
  if (version === null) return null;

  /**
   * The stored filename of one asset, or null when there is none.
   *
   * A filename, not a URL: the caller turns it into a signed one. Signing needs
   * `ASSET_URL_SECRET`, and `storage/env.ts` validates that at import — so a
   * repository importing the signer would make every route in the app refuse to
   * start without a secret only the reader needs. The same reason `removal.ts`
   * lives outside this layer.
   *
   * The name comes from the stored key rather than from a guess, because the
   * extension is the only record of the container format — `audioExtensionFor`
   * reads it back off the URL, and a name that disagrees with the bytes is a
   * download that will not open.
   *
   * An asset being removed is not offered. §4 keeps a version "listed and
   * unusable until removal is confirmed", and handing out a link to a file on
   * its way out is the unusable half not being honoured.
   */
  const keyOf = (type: AssetType): string | null =>
    version.assets.find(
      (candidate) => candidate.type === type && candidate.state === "READY",
    )?.storageKey ?? null;

  const audioKey = keyOf("AUDIO");
  const marksKey = keyOf("MARKS");

  return {
    version: toAudioVersion(version),
    documentId: version.document.id,
    documentTitle: version.document.title,
    // The text this recording was made from, not the document's current text.
    // D011: an outdated recording stays playable against its own snapshot, and
    // showing current text beside old audio is the specific mistake that teaches
    // a reader the highlighting is broken.
    snapshotText: version.snapshot.text,
    snapshotHash: version.snapshot.hash,
    snapshotIsExact: true,
    audioKey,
    marksKey,
    unavailable: version.deleting
      ? "ASSETS_DELETED"
      : audioKey === null && marksKey === null
        ? "ASSETS_PENDING"
        : null,
    // The asset's own measured duration, not the job's estimate. §6 asks for the
    // former, and an estimate presented as a measurement is how subtitle exports
    // end up with cue times nothing can honour. Null until the audio stage lands,
    // which is also what a marks-only recording reports forever.
    durationMs: version.durationMs,
    synthetic: true,
  };
};
