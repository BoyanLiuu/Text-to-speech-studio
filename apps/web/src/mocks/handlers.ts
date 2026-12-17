import {
  apiErrorSchema,
  homeSummarySchema,
  jobListSchema,
  paginationQuerySchema,
  sessionSchema,
  usageSummarySchema,
  type ApiError,
  createDocumentRequestSchema,
  createDocumentResponseSchema,
  documentLibrarySchema,
  documentQuerySchema,
  estimateRequestSchema,
  estimateResponseSchema,
  voiceCatalogSchema,
} from "@readalong/shared/contracts";
import {
  isTerminalJobStatus,
  type ApiErrorCode,
} from "@readalong/shared/domain";
import { queryDocuments } from "@readalong/shared/library";
import { PAGINATION, TEXT } from "@readalong/shared/limits";
import {
  countUtf8Bytes,
  describeIssue,
  describeProblem,
  hashCanonicalText,
  normalizeText,
  validateDraft,
} from "@readalong/shared/text";
import {
  catalogLanguages,
  findVoice,
  judgeEstimate,
  needsProviderVerification,
  remainingGenerationsOfSize,
  voicesFor,
} from "@readalong/shared/voices";
import { delay, http, HttpResponse } from "msw";
import { MOCK_IDENTITIES, isMockIdentityKey } from "./identities";
import {
  listDocuments,
  listJobs,
  readUsage,
  saveDocuments,
} from "./repository";
import { activeIdentityKey } from "./session";

/**
 * MSW handlers for `/api/v1`. These are the only implementation of the API in
 * phase 1, and they are held to the same contracts the real route handlers will
 * be: every response below is parsed through its Zod schema before it is
 * returned, so a handler that drifts from the contract fails here rather than
 * in a component.
 *
 * They deliberately do NOT fake anything the real API cannot do. No progress
 * percentages, no synthesized audio for arbitrary text, no inferred
 * authorization. FEATURE_ARCHITECTURE.md §1.
 */

/** Visible latency, so loading states are designed rather than theorised. */
const LATENCY_MS = 180;

const requestId = (): string => `mock_${crypto.randomUUID().slice(0, 8)}`;

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  UNAUTHENTICATED: 401,
  NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  QUOTA_EXCEEDED: 409,
  STORAGE_EXCEEDED: 409,
  CONCURRENCY_EXCEEDED: 409,
  PAYLOAD_TOO_LARGE: 413,
  VALIDATION_FAILED: 422,
  RATE_LIMITED: 429,
  GENERATION_DISABLED: 503,
  DELIVERY_DISABLED: 503,
  DEPENDENCY_UNAVAILABLE: 503,
  RETRY_NOT_ELIGIBLE: 409,
};

/**
 * `retryable` is the server's judgement and is stated per code, not derived
 * from the status. `QUOTA_EXCEEDED` and `IDEMPOTENCY_CONFLICT` are both 409 and
 * differ here, which is the whole reason the field exists.
 */
const RETRYABLE_BY_CODE: Record<ApiErrorCode, boolean> = {
  UNAUTHENTICATED: false,
  NOT_ALLOWED: false,
  NOT_FOUND: false,
  IDEMPOTENCY_CONFLICT: false,
  QUOTA_EXCEEDED: false,
  STORAGE_EXCEEDED: false,
  CONCURRENCY_EXCEEDED: true,
  PAYLOAD_TOO_LARGE: false,
  VALIDATION_FAILED: false,
  RATE_LIMITED: true,
  GENERATION_DISABLED: true,
  DELIVERY_DISABLED: true,
  DEPENDENCY_UNAVAILABLE: true,
  RETRY_NOT_ELIGIBLE: false,
};

const errorResponse = (
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
) => {
  const body: ApiError = apiErrorSchema.parse({
    error: {
      code,
      message,
      requestId: requestId(),
      retryable: RETRYABLE_BY_CODE[code],
      ...(details === undefined ? {} : { details }),
    },
  });
  return HttpResponse.json(body, { status: STATUS_BY_CODE[code] });
};

/**
 * Resolve the caller. Phase 1 reads the active identity from the same local
 * store the UI writes it to; from M05 this becomes a Clerk session. Both paths
 * answer the same two questions, and in the same order: is there a session at
 * all, and is that session allowed in?
 */
const authorize = ():
  { ok: true; userId: string } | { ok: false; response: Response } => {
  const key = activeIdentityKey();
  if (key === null || !isMockIdentityKey(key)) {
    return {
      ok: false,
      response: errorResponse("UNAUTHENTICATED", "No active session."),
    };
  }
  const identity = MOCK_IDENTITIES[key];
  if (!identity.allowlisted) {
    return {
      ok: false,
      response: errorResponse(
        "NOT_ALLOWED",
        "This account is not on the allowlist.",
      ),
    };
  }
  return { ok: true, userId: identity.userId };
};

/** Newest first, with the id as a stable tie-break. ARCHITECTURE.md §7. */
const byUpdatedAtDesc = <T extends { updatedAt: string; id: string }>(
  a: T,
  b: T,
): number => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

const paginate = <T>(items: readonly T[], offset: number, limit: number) => {
  const page = items.slice(offset, offset + limit);
  const nextOffset = offset + limit;
  return {
    items: page,
    total: items.length,
    offset,
    limit,
    nextOffset: nextOffset < items.length ? nextOffset : null,
  };
};

/**
 * Parse pagination, or reject the request.
 *
 * Rejecting matters more than it looks. Falling back to page one on a bad
 * `offset` or an over-large `limit` means a client paging bug produces a
 * plausible page here and first fails at M05, against the real API — which is
 * the single thing "the mock is held to the same contracts" exists to prevent.
 */
const readPagination = (
  url: URL,
):
  | { ok: true; offset: number; limit: number }
  | { ok: false; response: Response } => {
  const parsed = paginationQuerySchema.safeParse({
    offset: url.searchParams.get("offset") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    return {
      ok: false,
      response: errorResponse(
        "VALIDATION_FAILED",
        `offset must be a non-negative integer and limit an integer from 1 to ${PAGINATION.maxPageSize}.`,
        { issues: parsed.error.issues.map((issue) => issue.message) },
      ),
    };
  }

  return { ok: true, ...parsed.data };
};

export const handlers = [
  /**
   * The session. Unauthenticated is a 200 with `null`, not a 401: "nobody is
   * signed in" is the expected answer on a public page, and treating it as an
   * error puts a red entry in every visitor's console.
   */
  http.get("/api/v1/session", async () => {
    await delay(LATENCY_MS);
    const key = activeIdentityKey();
    if (key === null || !isMockIdentityKey(key)) {
      return HttpResponse.json(null);
    }
    return HttpResponse.json(sessionSchema.parse(MOCK_IDENTITIES[key]));
  }),

  http.get("/api/v1/documents", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    // Repeated `tags` parameters rather than one comma-joined value, so a tag
    // containing a comma cannot split into two.
    const parsed = documentQuerySchema.safeParse({
      q: url.searchParams.get("q") ?? undefined,
      tags: url.searchParams.getAll("tags"),
      language: url.searchParams.get("language") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      // Passed through as the raw string so the schema decides. Reading it as
      // `=== "true"` meant any other value silently became `false`, so
      // `?favorite=1` quietly returned only NON-favourites instead of being
      // rejected — the plausible-wrong-answer failure that `readPagination`
      // above exists to avoid.
      favorite: url.searchParams.get("favorite") ?? undefined,
      sort: url.searchParams.get("sort") ?? undefined,
      direction: url.searchParams.get("direction") ?? undefined,
      offset: url.searchParams.get("offset") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    if (!parsed.success) {
      return errorResponse(
        "VALIDATION_FAILED",
        "One or more library filters are not valid.",
        { issues: parsed.error.issues.map((issue) => issue.message) },
      );
    }

    await delay(LATENCY_MS);

    // `queryDocuments` lives in `packages/shared` because it is the definition
    // of what this endpoint means, not an implementation detail of the mock.
    // From M05 the same semantics run as SQL, and anything specified only here
    // would have to be rediscovered then.
    return HttpResponse.json(
      documentLibrarySchema.parse(
        queryDocuments(listDocuments(auth.userId), parsed.data),
      ),
    );
  }),

  http.get("/api/v1/jobs", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const page = readPagination(new URL(request.url));
    if (!page.ok) return page.response;
    const jobs = listJobs(auth.userId).sort(byUpdatedAtDesc);

    return HttpResponse.json(
      jobListSchema.parse(paginate(jobs, page.offset, page.limit)),
    );
  }),

  http.get("/api/v1/usage", async () => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);
    return HttpResponse.json(usageSummarySchema.parse(readUsage(auth.userId)));
  }),

  /** One request for the whole dashboard. See `homeSummarySchema`. */
  http.get("/api/v1/home", async () => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const documents = listDocuments(auth.userId).sort(byUpdatedAtDesc);
    const jobs = listJobs(auth.userId).sort(byUpdatedAtDesc);

    return HttpResponse.json(
      homeSummarySchema.parse({
        recentDocuments: documents.slice(0, 4),
        favoriteDocuments: documents.filter((document) => document.favorite),
        // "Active" is the complement of terminal, from the shared domain
        // definition rather than a list rewritten here. Spelling the statuses
        // out locally had already drifted: it omitted
        // `NEEDS_RECONCILIATION`, so a job holding a live reservation showed
        // as money reserved beside "No generation running" — the
        // numbers-that-do-not-agree the usage comments call worse than no
        // dashboard. An unresolved provider call is the most active thing in
        // the system; it is the one nobody can even cancel.
        activeJobs: jobs.filter((job) => !isTerminalJobStatus(job.status)),
        usage: readUsage(auth.userId),
        documentCount: documents.length,
      }),
    );
  }),
  /**
   * Create a document.
   *
   * The server does the work the client cannot be trusted with, exactly as the
   * real one will (FEATURE_ARCHITECTURE.md §2):
   *
   *  - **Re-validates** through the same `validateDraft` the editor used, so a
   *    draft the editor accepted cannot be rejected here for an unseen reason —
   *    and a client that skipped validation entirely is still refused.
   *  - **Recomputes the hash** over canonical UTF-8 rather than accepting one.
   *    A client hashing different bytes than it sent would bind a recording to
   *    text nobody has.
   *  - **Returns the real measurements**, which may differ from what the editor
   *    showed: normalization composes, folds and trims.
   */
  http.post("/api/v1/documents", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorResponse("VALIDATION_FAILED", "Body is not valid JSON.");
    }

    const parsed = createDocumentRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse("VALIDATION_FAILED", "Expected a title and text.");
    }

    // Raw byte ceiling first, before normalizing — the same order the real
    // server uses, so an oversize payload is refused without being decoded and
    // composed first.
    //
    // Measured in UTF-8 **bytes**, not `text.length`. Comparing UTF-16 units
    // against a byte limit under-enforces by up to 3×: a 600 000-character
    // Japanese paste is about 1.8 MB of UTF-8 but only 600 000 units, so it
    // sailed past this guard and was then fully composed and scanned — the
    // exact work the guard exists to skip — before coming back as a 422 rather
    // than a 413.
    // Title **and** text. Measuring only the text left the title unbounded past
    // this point, so an oversize one was normalized and scanned before the
    // length rule caught it. The schema now caps the title as well; both guards
    // are kept, because the schema bound is a payload ceiling and this one is
    // the product's.
    const rawBytes =
      countUtf8Bytes(parsed.data.text) + countUtf8Bytes(parsed.data.title);
    if (rawBytes > TEXT.maxRawFileBytes) {
      return errorResponse(
        "PAYLOAD_TOO_LARGE",
        `This text is over the ${(TEXT.maxRawFileBytes / 1024 / 1024).toFixed(0)} MB upload limit.`,
      );
    }

    const validation = validateDraft(parsed.data.title, parsed.data.text);
    if (!validation.ok) {
      return errorResponse(
        "VALIDATION_FAILED",
        validation.problems.map(describeProblem).join(" "),
        { problems: validation.problems },
      );
    }

    await delay(LATENCY_MS);

    const hash = await hashCanonicalText(validation.text);
    const now = new Date().toISOString();
    const document = {
      id: `doc_${crypto.randomUUID().slice(0, 8)}`,
      title: validation.title,
      codePointCount: validation.measurements.codePointCount,
      languageCodes: [],
      tags: [],
      favorite: false,
      audioVersionCount: 0,
      latestVersion: null,
      createdAt: now,
      updatedAt: now,
    };

    saveDocuments(auth.userId, [document, ...listDocuments(auth.userId)]);

    return HttpResponse.json(
      createDocumentResponseSchema.parse({
        document,
        canonical: {
          hash,
          normalizationVersion: validation.normalizationVersion,
          codePointCount: validation.measurements.codePointCount,
          utf8ByteCount: validation.measurements.utf8ByteCount,
        },
      }),
      { status: 201 },
    );
  }),
  /**
   * The voice catalog. Public-ish data, but still behind `authorize()` — the
   * real endpoint will be, and a mock that is laxer than the thing it stands in
   * for teaches the UI a shape it cannot keep.
   */
  http.get("/api/v1/voices", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const language = new URL(request.url).searchParams.get("language");

    return HttpResponse.json(
      voiceCatalogSchema.parse({
        voices: voicesFor(language ?? undefined).map((voice) => ({
          ...voice,
          // Null for the whole catalog in phase 1; see `voiceSchema`.
          previewUrl: null,
        })),
        languages: catalogLanguages(),
        needsProviderVerification,
      }),
    );
  }),

  /**
   * What a generation would cost.
   *
   * The server recounts the text rather than trusting a supplied length, for
   * the same reason it recomputes the hash: a client that counted different
   * text than it sent would show a figure for a document nobody has. The
   * allowance comes from the same derivation the usage page uses, so the two
   * cannot disagree about what is left.
   */
  http.post("/api/v1/generations/estimate", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorResponse("VALIDATION_FAILED", "Body is not valid JSON.");
    }

    const parsed = estimateRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse("VALIDATION_FAILED", "Expected text and a voice.");
    }

    if (findVoice(parsed.data.voiceId) === undefined) {
      return errorResponse(
        "VALIDATION_FAILED",
        `No voice called ${parsed.data.voiceId}.`,
      );
    }

    // Raw byte ceiling before normalizing, exactly as the create endpoint does.
    // Without it a multi-megabyte body was fully composed and scanned before any
    // limit was consulted — the work that guard exists to skip, reintroduced on
    // a new endpoint.
    if (countUtf8Bytes(parsed.data.text) > TEXT.maxRawFileBytes) {
      return errorResponse(
        "PAYLOAD_TOO_LARGE",
        `This text is over the ${(TEXT.maxRawFileBytes / 1024 / 1024).toFixed(0)} MB limit.`,
      );
    }

    // Counted from canonical text, not the raw string. Normalization composes
    // and trims, so an estimate taken before it is wrong in the direction that
    // matters for CJK.
    const normalized = normalizeText(parsed.data.text);

    // Text that cannot be normalized is refused, not priced at zero.
    // Substituting zero reported "$0.0000, affordable" for 50 000 characters
    // containing one control character — text the create endpoint then refuses
    // outright. A free estimate for work that cannot happen is the most
    // misleading answer available.
    if (!normalized.ok) {
      return errorResponse(
        "VALIDATION_FAILED",
        "This text contains characters that cannot be synthesized, so it cannot be priced.",
        { issues: normalized.issues.map(describeIssue) },
      );
    }

    const codePointCount = normalized.codePointCount;

    await delay(LATENCY_MS);

    const usage = readUsage(auth.userId);
    const available = usage.synthesis.availableMicrodollars;
    const verdict = judgeEstimate(codePointCount, available);

    return HttpResponse.json(
      estimateResponseSchema.parse({
        billedCharacters: verdict.estimate.billedCharacters,
        reservedMicrodollars: verdict.estimate.reservedMicrodollars,
        path: verdict.estimate.path,
        affordable: verdict.affordable,
        reason: verdict.affordable ? null : verdict.reason,
        shortfallMicrodollars: verdict.affordable
          ? 0
          : verdict.shortfallMicrodollars,
        availableMicrodollars: available,
        // No guard needed: `remainingGenerationsOfSize` returns 0 for an empty
        // document rather than Infinity.
        remainingGenerationsOfThisSize: remainingGenerationsOfSize(
          codePointCount,
          available,
        ),
      }),
    );
  }),
];
