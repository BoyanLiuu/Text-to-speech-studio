/**
 * Wire contracts for `/api/v1`. One definition, three consumers: the MSW
 * handlers that serve them in phase 1, the route handlers that will serve them
 * from M05, and the typed client that reads them. A response that satisfies
 * these schemas in the mock cannot fail to satisfy them later — that is the
 * entire reason phase 1 is worth doing before the backend exists.
 *
 * Only the endpoints M01 needs are defined. D039 makes the endpoint set
 * incremental on purpose; later milestones append.
 *
 * Sources: ARCHITECTURE.md §8, FEATURE_ARCHITECTURE.md §1 and §7.
 */

import { z } from "zod";
import {
  API_ERROR_CODES,
  JOB_STATUSES,
  SNAPSHOT_COMPATIBILITIES,
  STAGE_STATES,
  STAGE_TYPES,
  VERSION_CAPABILITIES,
} from "../domain/index.ts";
import {
  ADMISSION_REFUSALS,
  GENERATION_SCENARIOS,
} from "../generation/scenarios.ts";
import { PAGINATION } from "../limits/index.ts";

export const SCHEMA_VERSION = 1;

/* ---------------------------------------------------------------- envelopes */

/**
 * Every non-2xx response. `retryable` is the server's judgement, not the
 * client's guess — the client must not infer it from the status code, because
 * a confirmed failure and an unknown outcome can share one.
 */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
    requestId: z.string(),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * Offset pagination with a stable secondary sort. `nextOffset` is null at the
 * end rather than absent, so an exhausted page and a malformed one differ.
 */
export const paginatedSchema = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(PAGINATION.maxPageSize),
    nextOffset: z.number().int().nonnegative().nullable(),
  });

export const paginationQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(PAGINATION.maxPageSize)
    .default(PAGINATION.defaultPageSize),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/* ----------------------------------------------------------------- identity */

/**
 * The signed-in user as the browser is allowed to see them. `allowlisted` is
 * separate from being authenticated: Clerk can authenticate someone the server
 * still refuses, and that distinction decides whether they see the workspace or
 * an access-denied page. D009.
 */
export const sessionSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  /**
   * Nullable, because a Clerk account need not have one and the server must not
   * invent it.
   *
   * It was `z.email()`, which forced the session route to fabricate
   * `<id>@mock.invalid` for a row with no address — written when every account
   * came from the seed and the fallback "never fired". It fires on every new
   * sign-up now, and it fires on the access-denied screen specifically, whose
   * entire job is telling somebody *which* account was refused. A made-up
   * address there is worse than none.
   */
  email: z.email().nullable(),
  allowlisted: z.boolean(),
  /** True only in phase 1 and local development. Forbidden in production. */
  mock: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

/* ---------------------------------------------------------------- documents */

export const documentSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Unicode code points of the current text, not UTF-16 length. */
  codePointCount: z.number().int().nonnegative(),
  languageCodes: z.array(z.string()),
  favorite: z.boolean(),
  audioVersionCount: z.number().int().nonnegative(),
  /** Absent when no version has ever been generated. */
  latestVersion: z
    .object({
      id: z.string(),
      capability: z.enum(VERSION_CAPABILITIES),
      compatibility: z.enum(SNAPSHOT_COMPATIBILITIES),
      voiceId: z.string(),
      durationMs: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

export const documentListSchema = paginatedSchema(documentSummarySchema);
export type DocumentList = z.infer<typeof documentListSchema>;

/* --------------------------------------------------------------------- jobs */

export const jobStageSchema = z.object({
  type: z.enum(STAGE_TYPES),
  state: z.enum(STAGE_STATES),
  attempt: z.number().int().positive(),
  /** A short machine code, never a provider log line. FEATURE_ARCHITECTURE §7. */
  diagnosticCode: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
});
export type JobStage = z.infer<typeof jobStageSchema>;

/**
 * No `progress` and no `estimatedCompletion`, deliberately. Neither is knowable
 * for a provider task, and fabricating them is called out as forbidden in
 * USER_FLOWS.md §3. Stages and timestamps are what the UI shows instead.
 */
export const jobSummarySchema = z.object({
  id: z.string(),
  documentId: z.string(),
  documentTitle: z.string(),
  audioVersionId: z.string().nullable(),
  status: z.enum(JOB_STATUSES),
  stages: z.array(jobStageSchema),
  voiceId: z.string(),
  reservedMicrodollars: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type JobSummary = z.infer<typeof jobSummarySchema>;

export const jobListSchema = paginatedSchema(jobSummarySchema);
export type JobList = z.infer<typeof jobListSchema>;

/* -------------------------------------------------------------------- usage */

/**
 * `reserved` is money committed to work that has not settled. It is why
 * `available` is not `cap - consumed`: a job in flight has already spent its
 * worst case as far as admission is concerned.
 *
 * ### These are SHARED figures, not this account's
 *
 * `synthesis` and `storage` describe one allowance across every allowlisted
 * account — ARCHITECTURE.md §10 calls the four dollars "authoritative global"
 * and allocates a single "1 GB private quota", because both are one real bill
 * and one real bucket. Until M06 both implementations reported and enforced
 * them per owner, which bounded a user rather than the thing being paid for.
 *
 * They are shared because **admission spends them shared**. A per-account figure
 * beside a refusal that cited the shared pot is the dashboard disagreeing with
 * the decision that spends money, which is worse than no dashboard.
 *
 * `jobsToday` is the exception and genuinely per account: `RATE.jobsPerUserPerDay`
 * is written per user.
 *
 * **The mock answers these with one account's data.** It is a single browser
 * holding one identity's fixtures and cannot model a pot shared with accounts it
 * has never seen. For one account the two agree exactly, and no test can
 * distinguish them, because the mock never has a second account live at once.
 * Written down rather than papered over with cross-identity accounting in a
 * harness.
 */
export const usageSummarySchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM"),
  /** Shared across every account. See above. */
  synthesis: z.object({
    capMicrodollars: z.number().int().nonnegative(),
    consumedMicrodollars: z.number().int().nonnegative(),
    reservedMicrodollars: z.number().int().nonnegative(),
    availableMicrodollars: z.number().int().nonnegative(),
  }),
  /**
   * Shared across every account, so `usedBytes` may exceed the total of the
   * caller's own documents on `/usage/detail`. The difference is other
   * accounts' recordings, and the page shows it rather than letting its two
   * figures disagree.
   */
  storage: z.object({
    quotaBytes: z.number().int().nonnegative(),
    usedBytes: z.number().int().nonnegative(),
    reservedBytes: z.number().int().nonnegative(),
  }),
  /** Per account, unlike the two above. */
  jobsToday: z.object({
    used: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
  }),
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;

/* --------------------------------------------------------------------- home */

/**
 * The dashboard is one request, not five. D017 lists what it shows; splitting
 * it into a request per panel would make the home page a waterfall for data
 * that is cheap to assemble together.
 */
export const homeSummarySchema = z.object({
  recentDocuments: z.array(documentSummarySchema),
  favoriteDocuments: z.array(documentSummarySchema),
  activeJobs: z.array(jobSummarySchema),
  usage: usageSummarySchema,
  documentCount: z.number().int().nonnegative(),
});
export type HomeSummary = z.infer<typeof homeSummarySchema>;

/* ---------------------------------------------------- creating a document */

/**
 * What the browser sends to create a document.
 *
 * `text` is the **raw** editor contents, not canonical text. The server
 * normalizes and hashes it itself rather than trusting a client-supplied hash
 * (FEATURE_ARCHITECTURE.md §2) — a client that computed the hash over different
 * bytes than it sent would bind a recording to text nobody has.
 *
 * The limits are not duplicated here. `validateDraft` in `../text` holds them
 * once, and both the editor and the handler call it, so a document the editor
 * accepted cannot be one the server rejects for a reason the editor did not
 * know about.
 */
export const createDocumentRequestSchema = z.object({
  /**
   * Bounded here, generously, as a **payload** limit — not the product limit.
   * `validateDraft` enforces the real 200-character ceiling on normalized text;
   * this only stops an unbounded string reaching the normalizer at all. An
   * untyped `z.string()` let a 50 MB title past the raw-size guard (which
   * measured `text` alone) and be fully NFC-composed and scanned before
   * `TITLE_TOO_LONG` fired — exactly the work that guard exists to skip.
   */
  title: z.string().max(4096),
  text: z.string(),
});
export type CreateDocumentRequest = z.infer<typeof createDocumentRequestSchema>;

/**
 * The created document, plus what normalization made of its text.
 *
 * The measurements come back rather than being assumed: normalization can
 * change the length — composing jamo, folding CRLF, trimming edges — and the
 * editor showed a count taken before any of that. Returning the real numbers is
 * what lets the document page agree with the server instead of with the
 * keystrokes.
 */
export const createDocumentResponseSchema = z.object({
  document: documentSummarySchema,
  canonical: z.object({
    hash: z.string().regex(/^[0-9a-f]{64}$/u),
    normalizationVersion: z.number().int().positive(),
    codePointCount: z.number().int().nonnegative(),
    utf8ByteCount: z.number().int().nonnegative(),
  }),
});
export type CreateDocumentResponse = z.infer<
  typeof createDocumentResponseSchema
>;

/* ------------------------------------------------------- library querying */

/**
 * How the library is sorted. Every one of these is applied with the document
 * id as a secondary key — ARCHITECTURE.md §7 requires a stable sort, and
 * without the tie-break two documents sharing a timestamp can swap places
 * between page one and page two, so one is shown twice and another never.
 */
export const DOCUMENT_SORTS = [
  "updated",
  "created",
  "title",
  "duration",
] as const;
export type DocumentSort = (typeof DOCUMENT_SORTS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

/**
 * Recording status, as a filter. These are the states the library row already
 * distinguishes, named so the filter and the badge cannot disagree:
 *
 * - `ready` — a complete recording that still matches the current text
 * - `outdated` — a recording whose text has been edited since
 * - `partial` — audio without timing, or timing without audio
 * - `none` — never generated
 */
export const DOCUMENT_STATUSES = [
  "ready",
  "outdated",
  "partial",
  "none",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * The library's query, which is also its URL.
 *
 * Every field is optional and the defaults are the unfiltered view, so an empty
 * query string and a fully-specified one that happens to match it behave
 * identically. That matters because the filters live in the URL
 * (ARCHITECTURE.md §6): a shared or bookmarked link has to reproduce the view,
 * and the back button has to undo one filter rather than the whole page.
 */
export const documentQuerySchema = z.object({
  /** Title substring, case- and accent-insensitive. */
  q: z.string().trim().max(200).optional(),
  /** Matches a document with **any** version in this language. §7. */
  language: z.string().optional(),
  status: z.enum(DOCUMENT_STATUSES).optional(),
  /**
   * Accepts a boolean or the exact strings `"true"`/`"false"`, and rejects
   * anything else rather than treating it as false. A query string only ever
   * carries text, and a silently-coerced `?favorite=1` returned the opposite of
   * what it asked for.
   */
  favorite: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .optional(),
  sort: z.enum(DOCUMENT_SORTS).default("updated"),
  direction: z.enum(SORT_DIRECTIONS).default("desc"),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(PAGINATION.maxPageSize)
    .default(PAGINATION.defaultPageSize),
});
export type DocumentQuery = z.infer<typeof documentQuerySchema>;

/**
 * A library query read off a URL.
 *
 * Here, not in each implementation, because both the mock service worker and the
 * real route handler parse the same search params — and until this existed they
 * did it with two verbatim copies of the same ten lines, including the comment
 * below. Two copies is how "an invalid filter is refused identically by both"
 * stops being true: add a param to one and the other silently ignores it.
 *
 * Every value is handed over as the raw string so the schema decides. Reading
 * `favorite` as `=== "true"` made every other value quietly `false`, so
 * `?favorite=1` returned only NON-favourites instead of being rejected — a
 * plausible wrong answer, which is worse than an error.
 *
 * The parameter is the one method this reads rather than `URLSearchParams`
 * itself. That type needs `lib: ["DOM"]`, and this package exists to be safe for
 * both sides to import — adding DOM would type `document` and `window` here to
 * buy one signature. A structural parameter states the dependency exactly, and
 * `URLSearchParams` satisfies it without being named.
 */
/** Whatever a query string is being read out of: `URLSearchParams` satisfies it. */
type ReadableParams = { get: (name: string) => string | null };

export const parseDocumentQuery = (params: ReadableParams) =>
  documentQuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    language: params.get("language") ?? undefined,
    status: params.get("status") ?? undefined,
    favorite: params.get("favorite") ?? undefined,
    sort: params.get("sort") ?? undefined,
    direction: params.get("direction") ?? undefined,
    offset: params.get("offset") ?? undefined,
    limit: params.get("limit") ?? undefined,
  });

/**
 * The facets the library offers, counted over the owner's whole collection
 * rather than the current page.
 *
 * Returned with the list so the filter controls can be built from what exists
 * instead of a hardcoded set — and so a language with no documents left does
 * not linger as an option that returns nothing.
 */
export const documentFacetsSchema = z.object({
  languages: z.array(z.object({ code: z.string(), count: z.number().int() })),
  favoriteCount: z.number().int().nonnegative(),
});
export type DocumentFacets = z.infer<typeof documentFacetsSchema>;

export const documentLibrarySchema = paginatedSchema(
  documentSummarySchema,
).extend({
  facets: documentFacetsSchema,
  /** Total before filtering, so the empty state can tell "no documents" from "no matches". */
  unfilteredTotal: z.number().int().nonnegative(),
});
export type DocumentLibrary = z.infer<typeof documentLibrarySchema>;

/* --------------------------------------------------------------- voices */

export const voiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  languageCode: z.string(),
  languageName: z.string(),
  gender: z.enum(["female", "male"]),
  alsoReads: z.array(z.string()).optional(),
  /**
   * Where a sample of this voice can be fetched, or `null` when there is none.
   *
   * Null for the whole catalog in phase 1. D004 asks for *static* previews —
   * pre-recorded samples, not synthesis on demand — and no Polly samples exist
   * yet, because Gate 1 forbids calling Polly. Standing in a locally generated
   * voice would misrepresent the voice being chosen, which is the same class of
   * error as attaching mismatched speech marks: the selection UX would be
   * approved against differences that do not exist in the real provider.
   *
   * `USER_FLOWS.md` §8 lists "preview unavailable" as a required state, so this
   * is that state rather than a gap.
   */
  previewUrl: z.string().nullable(),
});
export type VoiceDto = z.infer<typeof voiceSchema>;

export const voiceCatalogSchema = z.object({
  voices: z.array(voiceSchema),
  languages: z.array(z.object({ code: z.string(), name: z.string() })),
  /** True while the catalog is a fixture rather than provider output. */
  needsProviderVerification: z.boolean(),
});
export type VoiceCatalog = z.infer<typeof voiceCatalogSchema>;

/* ----------------------------------------------------- generation estimate */

export const estimateRequestSchema = z.object({
  /**
   * Raw editor text. The server normalizes and counts it itself.
   *
   * Bounded as a payload ceiling, matching `createDocumentRequestSchema`. An
   * untyped `z.string()` let a multi-megabyte body be fully NFC-composed and
   * scanned before any limit was consulted — the exact work the raw-byte guard
   * on the create endpoint exists to skip, reintroduced on a new endpoint.
   */
  text: z.string().max(2_000_000),
  voiceId: z.string().max(64),
});
export type EstimateRequest = z.infer<typeof estimateRequestSchema>;

export const estimateResponseSchema = z.object({
  billedCharacters: z.number().int().nonnegative(),
  reservedMicrodollars: z.number().int().nonnegative(),
  path: z.enum(["synchronous", "asynchronous"]),
  affordable: z.boolean(),
  reason: z.enum(["QUOTA_EXCEEDED", "PROVIDER_LIMIT"]).nullable(),
  shortfallMicrodollars: z.number().int().nonnegative(),
  /** The allowance this was judged against, so the UI need not fetch it twice. */
  availableMicrodollars: z.number().int().nonnegative(),
  remainingGenerationsOfThisSize: z.number().int().nonnegative(),
});
export type EstimateResponse = z.infer<typeof estimateResponseSchema>;

/* ------------------------------------------------------- document detail */

/**
 * One generated recording.
 *
 * `capability`, `compatibility` and local reading progress are **three separate
 * facts** and are never collapsed into one status (FEATURE_ARCHITECTURE.md §7).
 * A recording can be complete, no longer match the current text, and be
 * half-listened-to, all at once — and merging them is how a reader concludes
 * that editing the text changed the audio.
 */
export const audioVersionSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  /** The immutable text this was synthesized from. */
  snapshotId: z.string(),
  snapshotHash: z.string(),
  /** What it can do, from which assets validated. */
  capability: z.enum(VERSION_CAPABILITIES),
  /** Whether its snapshot is still the document's current text. */
  compatibility: z.enum(SNAPSHOT_COMPATIBILITIES),
  voiceId: z.string(),
  languageCode: z.string(),
  durationMs: z.number().int().nonnegative().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  /**
   * Set while assets are being removed. The version stays listed and unusable
   * until removal is confirmed — FEATURE_ARCHITECTURE.md §4 releases the quota
   * only after the delete is verified, so a row that vanished optimistically
   * would claim space had been freed that may not have been.
   */
  deleting: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type AudioVersion = z.infer<typeof audioVersionSchema>;

export const documentDetailSchema = z.object({
  document: documentSummarySchema,
  /** The document's current, mutable text. */
  currentText: z.string(),
  currentTextHash: z.string(),
  versions: z.array(audioVersionSchema),
  /** Job records for this document, newest first. */
  activity: z.array(jobSummarySchema),
});
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

/**
 * Editing a document's metadata. Every field optional, because the controls
 * that use it — rename and favourite — are independent, and sending the other
 * would make each one a read-modify-write that can clobber.
 */
export const updateDocumentRequestSchema = z
  .object({
    title: z.string().max(4096).optional(),
    favorite: z.boolean().optional(),
    /**
     * The document's text, replaced wholesale.
     *
     * Unbounded here, like `createDocumentRequestSchema`'s: the real ceilings
     * are code points and UTF-8 bytes after normalization, which Zod cannot
     * express, so `admitDraft` enforces them. The route checks
     * `content-length` first so an oversized body is refused before it is read.
     *
     * **No snapshot is written by an edit.** A snapshot is the text a recording
     * was made from; changing `currentText` leaves every existing one untouched
     * and simply makes the recordings derived-outdated. That is D011, and it is
     * why this field can exist at all.
     */
    text: z.string().optional(),
  })
  // `strict`, or Zod strips unknown keys and the handler's "unrecognised
  // fields" rejection is unreachable — a client sending `codePointCount` got a
  // 200 and a silently ignored field.
  .strict()
  // And at least one field, or an empty body succeeded while bumping
  // `updatedAt`, which silently reorders the library.
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    { message: "Provide at least one field to change." },
  );
export type UpdateDocumentRequest = z.infer<typeof updateDocumentRequestSchema>;

/**
 * The result of asking for something to be deleted.
 *
 * `released` is what the caller must not assume: the quota is freed only once
 * removal is confirmed. A response saying the request was accepted is not a
 * response saying the bytes are gone.
 */
export const deletionResultSchema = z.object({
  id: z.string(),
  state: z.enum(["DELETING", "REMOVED"]),
  releasedBytes: z.number().int().nonnegative(),
  /** Accounting is retained even when the asset is not. §4. */
  accountingRetained: z.literal(true),
});
export type DeletionResult = z.infer<typeof deletionResultSchema>;

/* ----------------------------------------------------------- generations */

export const createGenerationRequestSchema = z
  .object({
    documentId: z.string().max(64),
    voiceId: z.string().max(64),
    /**
     * Development-only: which simulated lifecycle this job should follow.
     *
     * The real endpoint has no such field — a job does what the provider does.
     * It exists because every state in `USER_FLOWS.md` §8 has to be reachable
     * deliberately rather than by luck, and because MSW cannot be stubbed from
     * the test runner, so a scenario has to be *requested* rather than injected.
     */
    scenario: z.enum(GENERATION_SCENARIOS).optional(),
    /** Development-only: refuse admission, to exercise the rejection paths. */
    refuse: z.enum(ADMISSION_REFUSALS).optional(),
  })
  .strict();
export type CreateGenerationRequest = z.infer<
  typeof createGenerationRequestSchema
>;

/**
 * The answer to a generation request.
 *
 * `cached` is the case worth noticing: the same owner, document, snapshot and
 * voice configuration already has a validated recording, so nothing is
 * synthesized and nothing is charged. ARCHITECTURE.md §8 answers 200 for that
 * and 202 for an accepted job, and the difference is the difference between
 * spending money and not.
 */
export const createGenerationResponseSchema = z.object({
  job: jobSummarySchema.nullable(),
  cached: z.boolean(),
  /** Set when `cached` — the recording that already exists. */
  existingVersionId: z.string().nullable(),
  reservedMicrodollars: z.number().int().nonnegative(),
});
export type CreateGenerationResponse = z.infer<
  typeof createGenerationResponseSchema
>;

export const retryStageRequestSchema = z
  .object({ stage: z.enum(STAGE_TYPES) })
  .strict();
export type RetryStageRequest = z.infer<typeof retryStageRequestSchema>;

/**
 * Why a recording cannot be read along with.
 *
 * `SIMULATED_RECORDING` is the phase-1 state and the honest one.
 * FEATURE_ARCHITECTURE.md §1 forbids attaching mismatching marks or audio to
 * arbitrary text as if they were genuine synthesis, so a job that simulated a
 * success produced a version record and no assets. Saying so is the required
 * state, not a gap: the alternative — playing *some* audio over *some* text —
 * is the one thing the reader must never do.
 */
export const READER_UNAVAILABLE_REASONS = [
  "SIMULATED_RECORDING",
  "ASSETS_PENDING",
  "ASSETS_DELETED",
] as const;
export type ReaderUnavailableReason =
  (typeof READER_UNAVAILABLE_REASONS)[number];

/**
 * Everything the reader needs for one recording, in one response.
 *
 * One request rather than three, because the three are useless apart: text
 * without marks cannot highlight, marks without the exact text they address are
 * dangerous, and audio without either is a media player. They are fetched
 * together so there is no state in which the reader holds two of the three.
 */
export const readerBundleSchema = z.object({
  version: audioVersionSchema,
  documentId: z.string(),
  documentTitle: z.string(),
  /**
   * The immutable text this recording was synthesized from — not the document's
   * current text. D011: an outdated recording stays playable against its own
   * snapshot, and showing the current text beside old audio is the specific
   * mistake that teaches a reader the highlighting is broken.
   */
  snapshotText: z.string(),
  snapshotHash: z.string(),
  /**
   * Whether `snapshotText` really is the text this recording was synthesized
   * from, or the document's current text standing in for it.
   *
   * False for everything but the committed fixture, because phase 1 stores no
   * snapshots. The reader needs this to choose what to claim: telling a reader
   * that mismatched text is "the text as it was recorded" makes correct
   * synchronization look broken, which is the one impression this product
   * cannot afford.
   */
  snapshotIsExact: z.boolean(),
  /** Null when the recording has no real asset; see `unavailable`. */
  audioUrl: z.string().nullable(),
  marksUrl: z.string().nullable(),
  unavailable: z.enum(READER_UNAVAILABLE_REASONS).nullable(),
  /** From the asset, not estimated. Null when there is no asset. */
  durationMs: z.number().int().nonnegative().nullable(),
  /**
   * A locally produced development fixture rather than provider output. Shown
   * in the UI, not only recorded here — a reader judging synchronization should
   * know what spoke the words.
   */
  synthetic: z.boolean(),
});
export type ReaderBundle = z.infer<typeof readerBundleSchema>;

/* --------------------------------------------------------------- usage page */

/**
 * The usage page's own request.
 *
 * Separate from `usageSummarySchema`, which the dashboard embeds: the summary is
 * four numbers and this carries a per-document breakdown and a ledger. Putting
 * the breakdown in the summary would make every home-page load assemble a list
 * nobody is looking at.
 *
 * D023: the question this answers is "can I generate right now, and if not what
 * do I delete". Historical charts are out of scope, which is why there is no
 * series here and no date range to ask for.
 */
export const documentStorageSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  versionCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  outdatedBytes: z.number().int().nonnegative(),
  outdatedVersionCount: z.number().int().nonnegative(),
  /** Bytes whose removal is in flight. §4 releases quota only once confirmed. */
  deletingBytes: z.number().int().nonnegative(),
  /** Outdated and not already being removed — the honest cleanup offer. */
  reclaimableBytes: z.number().int().nonnegative(),
  /** Exactly the recordings that offer would remove. */
  reclaimableVersionIds: z.array(z.string()),
  /** Whether any recording would remain afterwards. The prompt depends on it. */
  keepsARecording: z.boolean(),
});

export const ledgerEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["reserved", "consumed", "released", "corrected"]),
  at: z.iso.datetime(),
  documentTitle: z.string(),
  microdollars: z.number().int().nonnegative(),
  note: z.string(),
});

export const usageDetailSchema = z.object({
  summary: usageSummarySchema,
  storage: z.object({
    documents: z.array(documentStorageSchema),
    /** Versions whose document is gone. §4: never pretend bytes do not exist. */
    orphanedBytes: z.number().int().nonnegative(),
    orphanedVersionIds: z.array(z.string()),
    /** Orphans not already being removed — what the button may actually take. */
    reclaimableOrphanBytes: z.number().int().nonnegative(),
    reclaimableOrphanIds: z.array(z.string()),
    totalBytes: z.number().int().nonnegative(),
    /** What removing every outdated recording and orphan would free. */
    reclaimableBytes: z.number().int().nonnegative(),
  }),
  /** Recent entries only, newest first. Not a complete account. */
  ledger: z.array(ledgerEntrySchema),
});
export type UsageDetail = z.infer<typeof usageDetailSchema>;
export type DocumentStorageEntry = z.infer<typeof documentStorageSchema>;
