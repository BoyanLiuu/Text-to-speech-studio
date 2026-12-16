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
} from "../domain/index";
import { PAGINATION } from "../limits/index";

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
  email: z.email(),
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
  tags: z.array(z.string()),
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
 */
export const usageSummarySchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM"),
  synthesis: z.object({
    capMicrodollars: z.number().int().nonnegative(),
    consumedMicrodollars: z.number().int().nonnegative(),
    reservedMicrodollars: z.number().int().nonnegative(),
    availableMicrodollars: z.number().int().nonnegative(),
  }),
  storage: z.object({
    quotaBytes: z.number().int().nonnegative(),
    usedBytes: z.number().int().nonnegative(),
    reservedBytes: z.number().int().nonnegative(),
  }),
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
