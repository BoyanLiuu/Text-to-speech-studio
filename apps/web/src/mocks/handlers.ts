import {
  apiErrorSchema,
  homeSummarySchema,
  jobSummarySchema,
  jobListSchema,
  paginationQuerySchema,
  sessionSchema,
  usageSummarySchema,
  type ApiError,
  createDocumentRequestSchema,
  createDocumentResponseSchema,
  createGenerationRequestSchema,
  createGenerationResponseSchema,
  readerBundleSchema,
  usageDetailSchema,
  retryStageRequestSchema,
  deletionResultSchema,
  documentDetailSchema,
  documentLibrarySchema,
  documentQuerySchema,
  documentSummarySchema,
  updateDocumentRequestSchema,
  estimateRequestSchema,
  estimateResponseSchema,
  voiceCatalogSchema,
} from "@readalong/shared/contracts";
import {
  isRetryableStageState,
  isRunningJobStatus,
  isTerminalJobStatus,
  type ApiErrorCode,
} from "@readalong/shared/domain";
import { queryDocuments } from "@readalong/shared/library";
import {
  PAGINATION,
  RATE,
  TEXT,
  formatMicrodollars,
} from "@readalong/shared/limits";
import {
  countCodePoints,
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
import { READING_ALONG_DURATION_MS } from "./fixtures";
import { MOCK_IDENTITIES, isMockIdentityKey } from "./identities";
import {
  isSimulated,
  projectAnyJob,
  projectStoredJob,
  type StoredJob,
} from "./stored-job";
import {
  deleteText,
  listDocuments,
  alignCurrentSnapshotHashes,
  findReplay,
  listJobs,
  recordReplay,
  listVersions,
  readText,
  readUsage,
  saveDocuments,
  saveJobs,
  saveVersions,
  writeText,
} from "./repository";
import { READING_ALONG_TEXT } from "./reading-along-text";
import {
  deriveLedger,
  deriveStorageBreakdown,
  reclaimableBytes,
} from "@readalong/shared/usage";
import { activeIdentityKey } from "./session";
import { estimateDurationMs } from "./versions";

/** Where the committed fixture assets are served from. Same origin, no network. */
const READING_ALONG_BASE = "/fixtures/reading-along";
const READING_ALONG_VERSION_ID = "ver_reading_along";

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

/**
 * Body text for a seeded fixture document.
 *
 * The fixtures declare a `codePointCount` and a duration but carry no prose —
 * they were written to make list states reachable, not to be read. This
 * produces filler of **exactly** the declared length, so the count the library
 * shows, the duration, and the storage figure all continue to agree; a shorter
 * or longer body would make the document page contradict the list it came from.
 *
 * It is filler and says so in the text itself. Nothing here is presented as
 * something a person wrote, and no audio is attached to it — the rule about not
 * pairing mismatched audio with text bites at M03, where the reader needs
 * genuinely matched fixtures.
 *
 * A document created through the editor carries its own real text and never
 * reaches this.
 */
const placeholderTextFor = (document: {
  title: string;
  codePointCount: number;
}): string => {
  const opening = `${document.title}. This is placeholder text for a seeded example document; it was never written by anyone and carries no recording of its own. `;
  const filler =
    "Sample sentences continue from here so that the length matches what the library reports. ";

  let text = opening;
  while (countCodePoints(text) < document.codePointCount) text += filler;

  // Trimmed to the exact declared length, by code points rather than by
  // `slice`, which counts UTF-16 units and would cut an astral character in
  // half — producing the lone surrogate that normalization rejects.
  return [...text].slice(0, document.codePointCount).join("");
};

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  UNAUTHENTICATED: 401,
  NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  QUOTA_EXCEEDED: 409,
  STORAGE_EXCEEDED: 409,
  CONCURRENCY_EXCEEDED: 409,
  DUPLICATE_IN_FLIGHT: 409,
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
  // Retryable, but not immediately: the answer changes once the job in flight
  // settles, and then it is a cache hit rather than a second charge.
  DUPLICATE_IN_FLIGHT: true,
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
    const parsed = documentQuerySchema.safeParse({
      q: url.searchParams.get("q") ?? undefined,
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
    // Projected on read. A stored job carries no stage states — they are
    // derived from its creation time and the clock, so a job progresses whether
    // or not anyone is watching it.
    const nowMs = Date.now();
    const jobs = listJobs(auth.userId)
      .map((job) => projectAnyJob(job, nowMs))
      .sort(byUpdatedAtDesc);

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

  /**
   * The usage page: the summary, a storage breakdown and recent ledger entries.
   *
   * Separate from `/usage` because the dashboard embeds that one, and assembling
   * a per-document breakdown on every home-page load is work nobody asked for.
   */
  http.get("/api/v1/usage/detail", async () => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const nowMs = Date.now();
    /**
     * Jobs first, and the summary with them.
     *
     * `readUsage` reads the jobs, and reading jobs *writes*: `settleFinishedJobs`
     * materializes an `AudioVersion` for any simulated job that has since
     * finished. Snapshotting the versions before that happened gave a response
     * whose own two storage figures disagreed — the "Used" meter counted the new
     * recording and the breakdown below it did not, until a reload.
     */
    const summary = readUsage(auth.userId);
    const ledger = deriveLedger(
      // Projected, like every other job read. The stored status of a simulated
      // job is a placeholder, and a ledger built from it would report every
      // finished generation as still reserved.
      listJobs(auth.userId).map((job) => projectAnyJob(job, nowMs)),
    );
    const documents = listDocuments(auth.userId);
    const versions = listVersions(auth.userId);
    const breakdown = deriveStorageBreakdown(documents, versions);

    return HttpResponse.json(
      usageDetailSchema.parse({
        summary,
        storage: {
          ...breakdown,
          reclaimableBytes: reclaimableBytes(breakdown),
        },
        ledger,
      }),
    );
  }),

  /** One request for the whole dashboard. See `homeSummarySchema`. */
  http.get("/api/v1/home", async () => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const homeNowMs = Date.now();
    const documents = listDocuments(auth.userId).sort(byUpdatedAtDesc);
    const jobs = listJobs(auth.userId)
      .map((job) => projectAnyJob(job, homeNowMs))
      .sort(byUpdatedAtDesc);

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
      favorite: false,
      audioVersionCount: 0,
      latestVersion: null,
      createdAt: now,
      updatedAt: now,
    };

    saveDocuments(auth.userId, [document, ...listDocuments(auth.userId)]);
    // The canonical text, so the document page shows what was written rather
    // than falling through to fixture filler.
    writeText(auth.userId, document.id, validation.text);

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
  /** One document, with every recording and the jobs that produced them. */
  http.get("/api/v1/documents/:id", async ({ params }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;
    await delay(LATENCY_MS);

    const id = String(params.id);
    const document = listDocuments(auth.userId).find(
      (entry) => entry.id === id,
    );
    // 404, never 403, for a document belonging to someone else. An id that
    // exists is not information a non-owner is entitled to.
    if (document === undefined) {
      return errorResponse("NOT_FOUND", "No such document.");
    }

    const detailNowMs = Date.now();
    const activity = listJobs(auth.userId)
      .map((job) => projectAnyJob(job, detailNowMs))
      .filter((job) => job.documentId === id)
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
      );

    // The real body when one was stored — which is every document created
    // through the editor. Only the seeded fixtures, which carry a character
    // count and no prose, fall through to filler.
    const stored = readText(auth.userId, id);
    const currentText = stored ?? placeholderTextFor(document);
    const currentTextHash = await hashCanonicalText(currentText);
    const versions = alignCurrentSnapshotHashes(
      auth.userId,
      id,
      currentTextHash,
    ).sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    );

    return HttpResponse.json(
      documentDetailSchema.parse({
        document,
        currentText,
        currentTextHash,
        // Aligned above rather than rewritten on the way out. The response
        // used to substitute the real hash while leaving the stored record a
        // fiction, so the cache check next door compared against a value no
        // reader ever saw. See `alignCurrentSnapshotHashes`.
        versions,
        activity,
      }),
    );
  }),

  /** Rename, favourite, retag. Each field independent — see the request schema. */
  http.patch("/api/v1/documents/:id", async ({ params, request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorResponse("VALIDATION_FAILED", "Body is not valid JSON.");
    }

    const parsed = updateDocumentRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse("VALIDATION_FAILED", "Unrecognised fields.");
    }

    const documents = listDocuments(auth.userId);
    const index = documents.findIndex(
      (entry) => entry.id === String(params.id),
    );
    if (index === -1) return errorResponse("NOT_FOUND", "No such document.");

    const existing = documents[index];
    let title = existing.title;

    if (parsed.data.title !== undefined) {
      // Validated through the same rule the editor uses, so a title the editor
      // would refuse cannot be set by a rename.
      const validation = validateDraft(parsed.data.title, "placeholder");
      if (!validation.ok) {
        const titleProblems = validation.problems.filter((problem) =>
          problem.code.startsWith("TITLE_"),
        );
        if (titleProblems.length > 0) {
          return errorResponse(
            "VALIDATION_FAILED",
            titleProblems.map(describeProblem).join(" "),
          );
        }
      }
      title = validation.ok ? validation.title : existing.title;
    }

    const updated = {
      ...existing,
      title,
      favorite: parsed.data.favorite ?? existing.favorite,
      updatedAt: new Date().toISOString(),
    };

    documents[index] = updated;
    saveDocuments(auth.userId, documents);
    await delay(LATENCY_MS);

    return HttpResponse.json(documentSummarySchema.parse(updated));
  }),

  /**
   * Delete one recording.
   *
   * Two phases, as FEATURE_ARCHITECTURE.md §4 requires: the version is marked
   * `DELETING` and *stays listed*, then the assets go, then — and only then —
   * the quota is released and the record removed. There is no S3 here to fail,
   * but the states have to exist in phase 1 or the UI gets designed against an
   * instant deletion that the real one is not.
   *
   * `confirm=true` performs the second phase. The UI calls both in sequence; a
   * real client would be told the first phase succeeded and poll.
   */
  /**
   * Everything the reader needs for one recording.
   *
   * The snapshot text served here is the text the recording was made from, and
   * in phase 1 only one recording has a real one: the committed fixture, whose
   * marks were measured from its own audio. Every other version is a simulated
   * success and is reported as `SIMULATED_RECORDING` with no assets at all.
   *
   * That refusal is the feature. §1 forbids attaching mismatching marks or
   * audio to arbitrary text as genuine synthesis, and a reader that played
   * *some* audio while highlighting *some* words would be worse than one that
   * says it has nothing — it would look like it worked.
   */
  http.get("/api/v1/audio-versions/:id/reader", async ({ params }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    const id = String(params.id);
    const version = listVersions(auth.userId).find(
      (candidate) => candidate.id === id,
    );
    if (version === undefined) {
      return errorResponse("NOT_FOUND", "No such recording.");
    }

    const document = listDocuments(auth.userId).find(
      (candidate) => candidate.id === version.documentId,
    );
    if (document === undefined) {
      // A version whose document is gone. It still occupies storage — §4 is
      // explicit that an orphan's bytes exist — but there is nothing to read.
      return errorResponse("NOT_FOUND", "No such recording.");
    }

    await delay(LATENCY_MS);

    const isFixture = version.id === READING_ALONG_VERSION_ID;
    const snapshotText = isFixture
      ? READING_ALONG_TEXT
      : (readText(auth.userId, version.documentId) ??
        placeholderTextFor(document));

    return HttpResponse.json(
      readerBundleSchema.parse({
        version,
        documentId: document.id,
        documentTitle: document.title,
        snapshotText,
        snapshotHash: await hashCanonicalText(snapshotText),
        snapshotIsExact: isFixture,
        audioUrl:
          isFixture && !version.deleting
            ? `${READING_ALONG_BASE}/audio.m4a`
            : null,
        marksUrl:
          isFixture && !version.deleting
            ? `${READING_ALONG_BASE}/marks.jsonl`
            : null,
        // `deleting` first. Checking `isFixture` first made the one version with
        // real assets the one version that could never report being removed: a
        // stranded delete served audio and played normally while the document
        // page said "Deleting".
        unavailable: version.deleting
          ? "ASSETS_DELETED"
          : isFixture
            ? null
            : "SIMULATED_RECORDING",
        durationMs:
          isFixture && !version.deleting ? READING_ALONG_DURATION_MS : null,
        synthetic: isFixture,
      }),
    );
  }),

  http.delete("/api/v1/audio-versions/:id", async ({ params, request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    const id = String(params.id);
    const confirm = new URL(request.url).searchParams.get("confirm") === "true";

    const versions = listVersions(auth.userId);
    const index = versions.findIndex((version) => version.id === id);
    if (index === -1) return errorResponse("NOT_FOUND", "No such recording.");

    await delay(LATENCY_MS);
    const version = versions[index];

    // Already marked, and asked again without confirming: treat it as a retry
    // of the removal rather than re-marking it. Without this a version whose
    // confirm call never landed — a rejected request, a closed tab, a reload
    // between the two calls — was stranded forever: unplayable, undeletable,
    // and still counted in storage, with no handler able to clear the flag.
    if (!confirm && version.deleting) {
      return HttpResponse.json(
        deletionResultSchema.parse({
          id,
          state: "DELETING",
          releasedBytes: 0,
          accountingRetained: true,
        }),
      );
    }

    if (!confirm) {
      versions[index] = { ...version, deleting: true };
      saveVersions(auth.userId, versions);
      return HttpResponse.json(
        deletionResultSchema.parse({
          id,
          state: "DELETING",
          // Nothing released yet. Reporting the bytes here would let the UI
          // claim space was freed before anything was deleted.
          releasedBytes: 0,
          accountingRetained: true,
        }),
      );
    }

    // Idempotent: deleting an already-removed version is a success, because a
    // retry after a lost response must not be an error.
    const remaining = versions.filter((entry) => entry.id !== id);
    saveVersions(auth.userId, remaining);

    // The document's summary has to follow, or the library keeps advertising a
    // recording that no longer exists.
    const documents = listDocuments(auth.userId);
    const documentIndex = documents.findIndex(
      (entry) => entry.id === version.documentId,
    );
    if (documentIndex !== -1) {
      // Sorted, not assumed. The GET handler sorts explicitly because stored
      // order is not trusted; taking `[0]` here trusted it anyway, so once a
      // generation appends a version (M03) deleting the head would have set
      // `latestVersion` to the OLDEST recording and the library row would
      // advertise the wrong voice and duration.
      const siblings = remaining
        .filter((entry) => entry.documentId === version.documentId)
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
        );
      const newest = siblings[0];
      documents[documentIndex] = {
        ...documents[documentIndex],
        audioVersionCount: siblings.length,
        latestVersion:
          newest === undefined
            ? null
            : {
                id: newest.id,
                capability: newest.capability,
                compatibility: newest.compatibility,
                voiceId: newest.voiceId,
                durationMs: newest.durationMs,
              },
        updatedAt: new Date().toISOString(),
      };
      saveDocuments(auth.userId, documents);
    }

    return HttpResponse.json(
      deletionResultSchema.parse({
        id,
        state: "REMOVED",
        releasedBytes: version.sizeBytes,
        // §4: accounting survives the asset. The ledger records what was spent,
        // and deleting the output does not unspend it.
        accountingRetained: true,
      }),
    );
  }),

  /**
   * Delete a document and everything under it.
   *
   * "Only after coordinated asset handling" (§4): the recordings go first, and
   * their bytes are released as they are confirmed, before the document record
   * is removed. Removing the document first would orphan the versions — they
   * are keyed by `documentId` and nothing else would ever find them again.
   */
  http.delete("/api/v1/documents/:id", async ({ params }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    const id = String(params.id);
    const documents = listDocuments(auth.userId);
    if (!documents.some((entry) => entry.id === id)) {
      return errorResponse("NOT_FOUND", "No such document.");
    }

    await delay(LATENCY_MS);

    const versions = listVersions(auth.userId);
    const doomed = versions.filter((version) => version.documentId === id);
    const releasedBytes = doomed.reduce(
      (total, version) => total + version.sizeBytes,
      0,
    );

    saveVersions(
      auth.userId,
      versions.filter((version) => version.documentId !== id),
    );
    saveDocuments(
      auth.userId,
      documents.filter((entry) => entry.id !== id),
    );
    deleteText(auth.userId, id);
    // Jobs are deliberately NOT deleted: they are the accounting record of what
    // was spent, and §4 keeps that after the asset is gone.

    return HttpResponse.json(
      deletionResultSchema.parse({
        id,
        state: "REMOVED",
        releasedBytes,
        accountingRetained: true,
      }),
    );
  }),
  /**
   * Admit a generation, or refuse it.
   *
   * The order of the checks is the design, not an implementation detail
   * (FEATURE_ARCHITECTURE.md §3). Each one that passes commits a little more,
   * so the cheapest and most final refusals come first and nothing is reserved
   * until everything has been agreed:
   *
   *  1. The document and voice exist, and the voice can read the language.
   *  2. **A cache hit short-circuits everything else** — same owner, document,
   *     snapshot and voice means the recording already exists, so no money is
   *     spent and no concurrency slot is used. 200, not 202.
   *  3. Concurrency, which is a "try again shortly", not a "no".
   *  4. The daily job count.
   *  5. The budget, last, because it is the only check whose refusal the user
   *     cannot resolve by waiting.
   *
   * The reservation is taken only after all of them pass. Taking it earlier and
   * releasing it on refusal would be the same thing on a happy path and a leak
   * on every other.
   */
  http.post("/api/v1/generations", async ({ request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorResponse("VALIDATION_FAILED", "Body is not valid JSON.");
    }

    const parsed = createGenerationRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse(
        "VALIDATION_FAILED",
        "Expected a document and a voice.",
      );
    }

    const { documentId, voiceId, scenario, refuse } = parsed.data;

    /**
     * Replay before anything else.
     *
     * A client that retried because the first response was lost must get the
     * first answer back, not a second job holding a second reservation. This
     * has to precede admission: re-running the checks on a replay could refuse
     * a request that already succeeded, and a reservation already taken would
     * be taken again.
     */
    const idempotencyKey = request.headers.get("idempotency-key");
    if (idempotencyKey !== null) {
      const replay = findReplay(auth.userId, idempotencyKey);
      if (replay !== undefined) {
        await delay(LATENCY_MS);
        // Re-parsed, not trusted. The body came back out of local storage,
        // where anything could have written it.
        const replayed = createGenerationResponseSchema.safeParse(replay.body);
        if (replayed.success) return HttpResponse.json(replayed.data);
      }
    }

    const documents = listDocuments(auth.userId);
    const document = documents.find((entry) => entry.id === documentId);
    if (document === undefined) {
      return errorResponse("NOT_FOUND", "No such document.");
    }

    const voice = findVoice(voiceId);
    if (voice === undefined) {
      return errorResponse("VALIDATION_FAILED", `No voice called ${voiceId}.`);
    }

    const text =
      readText(auth.userId, documentId) ?? placeholderTextFor(document);
    const normalized = normalizeText(text);
    if (!normalized.ok || normalized.codePointCount === 0) {
      return errorResponse(
        "VALIDATION_FAILED",
        "This document's text cannot be synthesized.",
      );
    }

    // Development-only refusals, so every rejection path in USER_FLOWS §8 is
    // reachable deliberately. Checked here rather than at the top so that a
    // refused request has still been validated — a scenario that skipped
    // validation would prove nothing about the real refusal.
    if (refuse === "connection") {
      return errorResponse(
        "DEPENDENCY_UNAVAILABLE",
        "The generation service cannot be reached. Nothing was started and nothing was reserved.",
      );
    }

    const currentHash = await hashCanonicalText(normalized.text);
    // Align before comparing — see `alignCurrentSnapshotHashes`. Seeded
    // versions carry a stand-in hash, so a hash comparison against the stored
    // value would never match and every seeded recording would be regenerated
    // and charged for again.
    const versions = alignCurrentSnapshotHashes(
      auth.userId,
      documentId,
      currentHash,
    );

    // Cache hit. Scoped to owner, document, snapshot and voice — never across
    // documents, per FEATURE_ARCHITECTURE.md §2.
    const cached = versions.find(
      (version) =>
        version.documentId === documentId &&
        version.voiceId === voiceId &&
        // The hash, not `compatibility`. That flag is written when a version is
        // created and nothing recomputes it when the text changes, so trusting
        // it meant editing a document and regenerating returned a recording of
        // the *old* text, reported as a cache hit. Serving the wrong audio is a
        // worse failure than the double charge this check exists to prevent.
        version.snapshotHash === currentHash &&
        version.capability === "FULL" &&
        !version.deleting,
    );
    if (cached !== undefined) {
      await delay(LATENCY_MS);
      const body = createGenerationResponseSchema.parse({
        job: null,
        cached: true,
        existingVersionId: cached.id,
        reservedMicrodollars: 0,
      });
      if (idempotencyKey !== null) {
        recordReplay(auth.userId, { key: idempotencyKey, body });
      }
      return HttpResponse.json(body);
    }

    const nowMs = Date.now();
    const stored = listJobs(auth.userId);
    // `projectAnyJob`, not `projectStoredJob`: the seeded fixture jobs predate
    // the simulator and describe their states directly.
    const projected = stored.map((job) => projectAnyJob(job, nowMs));

    /**
     * Concurrency counts jobs that are *working*, which is not the same as jobs
     * that are not finished.
     *
     * A job awaiting reconciliation is unresolved but is not occupying a worker
     * — it is waiting for evidence about a call that has already been made.
     * Counting it meant the two seeded fixtures (one in flight, one unresolved)
     * filled both slots, and since an unresolved job never resolves on its own,
     * nothing could ever be generated again. One ambiguous outcome would have
     * disabled the product.
     *
     * Its **reservation** still stands — see `deriveUsage`. That is the control
     * that matters for money; this one is about simultaneous work.
     */
    const active = projected.filter((job) => isRunningJobStatus(job.status));

    /**
     * This exact recording is already being made.
     *
     * The cache above matches *finished* recordings, and a running job has
     * produced none — there is nothing to match until it settles. So without
     * this, pressing Generate twice admitted a second job, took a second
     * reservation and ended with two identical recordings and two charges. The
     * panel disables the button for the same reason, but the panel is not the
     * authorization boundary: a client that asked anyway must not be able to
     * pay twice for the same synthesis.
     *
     * Matched on document and voice, deliberately coarser than the cache, which
     * also compares the snapshot. Two reasons. A seeded job's `snapshotHash` is
     * a stand-in — the same fabrication `alignCurrentSnapshotHashes` exists to
     * absorb — so comparing hashes would wave the fixture's in-flight job
     * straight through. And the one case this refuses that the cache would not,
     * where the text was edited while a job for the older text runs, is refused
     * only until that job settles.
     */
    const duplicate = active.find(
      (job) => job.documentId === documentId && job.voiceId === voiceId,
    );
    if (refuse === undefined && duplicate !== undefined) {
      return errorResponse(
        "DUPLICATE_IN_FLIGHT",
        `${voice.name} is already making a recording of this document. Nothing was started, reserved or charged.`,
      );
    }

    if (
      refuse !== "quota" &&
      refuse !== "storage" &&
      active.length >= RATE.concurrentJobsPerUser
    ) {
      return errorResponse(
        "CONCURRENCY_EXCEEDED",
        `${RATE.concurrentJobsPerUser} generations are already running. Wait for one to finish — this is a limit on at-once, not on today.`,
      );
    }

    const today = new Date(nowMs).toISOString().slice(0, 10);
    const startedToday = projected.filter((job) =>
      job.createdAt.startsWith(today),
    ).length;
    if (refuse === undefined && startedToday >= RATE.jobsPerUserPerDay) {
      return errorResponse(
        "RATE_LIMITED",
        `${RATE.jobsPerUserPerDay} generations have been started today, which is the daily limit.`,
      );
    }

    const usage = readUsage(auth.userId);
    const verdict = judgeEstimate(
      normalized.codePointCount,
      usage.synthesis.availableMicrodollars,
    );

    if (refuse === "storage") {
      return errorResponse(
        "STORAGE_EXCEEDED",
        "There is not enough storage left for the audio this would produce. Delete a recording to free some.",
      );
    }

    if (refuse === "quota" || !verdict.affordable) {
      const shortfall = verdict.affordable ? 0 : verdict.shortfallMicrodollars;
      return errorResponse(
        verdict.affordable || verdict.reason === "QUOTA_EXCEEDED"
          ? "QUOTA_EXCEEDED"
          : "PAYLOAD_TOO_LARGE",
        verdict.affordable || verdict.reason === "QUOTA_EXCEEDED"
          ? `This needs ${formatMicrodollars(verdict.estimate.reservedMicrodollars)} and only ${formatMicrodollars(usage.synthesis.availableMicrodollars)} is left this month${shortfall > 0 ? `, short by ${formatMicrodollars(shortfall)}` : ""}.`
          : "This document is too long for the provider to synthesize in one piece.",
      );
    }

    await delay(LATENCY_MS);

    // Everything has passed; now the reservation is taken and the job exists.
    const createdAt = new Date(nowMs).toISOString();
    const job: StoredJob = {
      id: `job_${crypto.randomUUID().slice(0, 8)}`,
      documentId,
      documentTitle: document.title,
      audioVersionId: null,
      status: "QUEUED",
      stages: [],
      voiceId,
      reservedMicrodollars: verdict.estimate.reservedMicrodollars,
      // Two stages, so half each. Recorded now because the total grows with
      // every retry and cannot be halved back later.
      perStageMicrodollars: Math.round(
        verdict.estimate.reservedMicrodollars / 2,
      ),
      estimatedDurationMs: estimateDurationMs(
        verdict.estimate.billedCharacters,
      ),
      createdAt,
      updatedAt: createdAt,
      simulation: {
        createdAtMs: nowMs,
        scenario: scenario ?? "success",
      },
      snapshotHash: currentHash,
      languageCode: voice.languageCode,
    };

    // Re-read rather than reusing `stored`, which was taken before the latency
    // above. Two overlapping POSTs both held the same snapshot, and the second
    // write dropped the first job while its reservation stayed counted nowhere.
    saveJobs(auth.userId, [job, ...listJobs(auth.userId)]);

    const body = createGenerationResponseSchema.parse({
      job: projectStoredJob(job, nowMs),
      cached: false,
      existingVersionId: null,
      reservedMicrodollars: job.reservedMicrodollars,
    });
    if (idempotencyKey !== null) {
      recordReplay(auth.userId, { key: idempotencyKey, body });
    }

    return HttpResponse.json(
      body,
      // 202, per §3: accepted, not finished.
      { status: 202 },
    );
  }),

  /**
   * Retry one stage.
   *
   * Only a confirmed failure. A stage whose outcome is unknown is refused here
   * as well as hidden in the UI — a client that asked anyway must not be able
   * to pay for the same synthesis twice, and the UI is not the authorization
   * boundary.
   */
  http.post("/api/v1/jobs/:id/retry", async ({ params, request }) => {
    const auth = authorize();
    if (!auth.ok) return auth.response;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorResponse("VALIDATION_FAILED", "Body is not valid JSON.");
    }

    const parsed = retryStageRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return errorResponse("VALIDATION_FAILED", "Expected a stage to retry.");
    }

    const nowMs = Date.now();
    const stored = listJobs(auth.userId);
    const index = stored.findIndex((job) => job.id === String(params.id));
    if (index === -1) return errorResponse("NOT_FOUND", "No such job.");

    const job = stored[index];
    if (!isSimulated(job)) {
      // Seeded fixture jobs describe fixed states and carry no simulation, so
      // there is nothing to re-run. Their stage states already decide
      // eligibility — the unresolved fixture is refused by the check below
      // either way, which is the behaviour that matters.
      return errorResponse(
        "RETRY_NOT_ELIGIBLE",
        "This job is a fixture and cannot be re-run.",
      );
    }
    const projected = projectStoredJob(job, nowMs);
    const stage = projected.stages.find(
      (candidate: { type: string }) => candidate.type === parsed.data.stage,
    );

    if (stage === undefined) {
      return errorResponse("NOT_FOUND", "No such stage on this job.");
    }

    if (!isRetryableStageState(stage.state)) {
      return errorResponse(
        "RETRY_NOT_ELIGIBLE",
        stage.state === "NEEDS_RECONCILIATION"
          ? "This stage's outcome is unknown. Retrying could pay for the same synthesis twice, so it cannot be retried until the outcome is established."
          : `A stage can only be retried once it has definitely failed. This one is ${stage.state.toLowerCase()}.`,
      );
    }

    // A retry reserves again. §4: "explicit confirmed-failed stage only,
    // reserve again" — the first attempt's reservation settled against a
    // failure and is not reusable.
    const usage = readUsage(auth.userId);
    // `perStageMicrodollars`, not half of `reservedMicrodollars` — the latter
    // is the running total and already includes earlier retries.
    const perStage =
      job.perStageMicrodollars ?? Math.round(job.reservedMicrodollars / 2);
    if (perStage > usage.synthesis.availableMicrodollars) {
      return errorResponse(
        "QUOTA_EXCEEDED",
        `Retrying needs ${formatMicrodollars(perStage)} and only ${formatMicrodollars(usage.synthesis.availableMicrodollars)} is left this month.`,
      );
    }

    await delay(LATENCY_MS);

    const updated: StoredJob = {
      ...job,
      reservedMicrodollars: job.reservedMicrodollars + perStage,
      simulation: {
        ...job.simulation,
        overrides: {
          ...job.simulation.overrides,
          [parsed.data.stage]: {
            restartedAtMs: nowMs - job.simulation.createdAtMs,
            attempt: stage.attempt + 1,
          },
        },
      },
    };

    // Same reason as the create path: `stored` and `index` predate the latency,
    // so writing the whole array back would clobber anything created meanwhile.
    const current = listJobs(auth.userId);
    const at = current.findIndex((candidate) => candidate.id === updated.id);
    if (at === -1) return errorResponse("NOT_FOUND", "No such job.");
    current[at] = updated;
    saveJobs(auth.userId, current);

    return HttpResponse.json(
      jobSummarySchema.parse(projectStoredJob(updated, nowMs)),
    );
  }),
];
