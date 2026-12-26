/**
 * Domain vocabulary — the state machines and enumerations the whole system
 * agrees on. Browser-safe: no Prisma, no AWS, no secrets. The mock layer in
 * phase 1 and the real services from M05 both speak exactly this.
 *
 * Sources: ARCHITECTURE.md §7, FEATURE_ARCHITECTURE.md §3.
 */

/**
 * Stage lifecycle. The two states that matter most are the ones most systems
 * omit:
 *
 * - `NEEDS_RECONCILIATION` — we called a paid provider and do not know what
 *   happened. Not a failure, because retrying could pay twice; not a success,
 *   because there may be no asset. Only evidence resolves it.
 * - `FAILED` — *confirmed* failed. This is the only state a retry is allowed
 *   from, which is why it is distinct from the one above.
 */
export const STAGE_STATES = [
  "PENDING",
  "SUBMITTING",
  "WAITING_PROVIDER",
  "VALIDATING",
  "SUCCEEDED",
  "FAILED",
  "NEEDS_RECONCILIATION",
  "CANCELLED",
] as const;
export type StageState = (typeof STAGE_STATES)[number];

/** A stage a retry may be started from. Nothing else. FEATURE_ARCHITECTURE §3. */
export const isRetryableStageState = (state: StageState): boolean =>
  state === "FAILED";

/** Terminal states stop the active-jobs poll. D022. */
export const isTerminalStageState = (state: StageState): boolean =>
  state === "SUCCEEDED" || state === "FAILED" || state === "CANCELLED";

/**
 * A job runs two independent stages over one snapshot. Either can succeed while
 * the other fails, which is the whole reason partial success is a product state
 * rather than an error. D015.
 */
export const STAGE_TYPES = ["AUDIO", "MARKS"] as const;
export type StageType = (typeof STAGE_TYPES)[number];

/**
 * Job status aggregated from its stages. `PARTIAL` means exactly one stage
 * succeeded: audio without marks plays but cannot highlight; marks without
 * audio exports text and timing but cannot play.
 */
export const JOB_STATUSES = [
  "QUEUED",
  "PROCESSING",
  "SUCCEEDED",
  "PARTIAL",
  "FAILED",
  "NEEDS_RECONCILIATION",
  "CANCELLED",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const isTerminalJobStatus = (status: JobStatus): boolean =>
  status === "SUCCEEDED" ||
  status === "PARTIAL" ||
  status === "FAILED" ||
  status === "CANCELLED";

/**
 * Whether work is still expected to happen on its own.
 *
 * Deliberately narrower than "not terminal": `NEEDS_RECONCILIATION` is neither,
 * and conflating the two gets both callers wrong. It is not *running*, so the
 * dashboard must not count it among what is in flight or show it twice; and
 * nothing the client does advances it, so polling for it is a dashboard that
 * never stops costing something to leave open. Reconciliation is a server
 * concern, and its result arrives on the next deliberate read.
 *
 * The admission check counts concurrency the same way, so client and server
 * agree on what "in flight" means.
 */
export const isRunningJobStatus = (status: JobStatus): boolean =>
  status === "QUEUED" || status === "PROCESSING";

/**
 * What a generated version can actually do, derived from which assets validated.
 * The reader and the export panel both branch on this rather than on job status.
 */
export const VERSION_CAPABILITIES = [
  /** Audio and marks both valid: play with word and sentence highlighting. */
  "FULL",
  /** Audio only: plays, no highlighting, no subtitle export. */
  "AUDIO_ONLY",
  /** Marks only: text and raw timing export, no playback. */
  "MARKS_ONLY",
  /** Neither validated. */
  "UNAVAILABLE",
] as const;
export type VersionCapability = (typeof VERSION_CAPABILITIES)[number];

/**
 * Whether a recording still matches the document's current text. Editing a
 * document never mutates an existing snapshot or its audio — it makes the
 * recording *outdated*, and the recording still opens against its own original
 * text. D011.
 */
export const SNAPSHOT_COMPATIBILITIES = ["CURRENT", "OUTDATED"] as const;
export type SnapshotCompatibility = (typeof SNAPSHOT_COMPATIBILITIES)[number];

/**
 * The two files a recording is made of, one per stage.
 *
 * Named for the stage that produces them, not for a container format. The names
 * were `AUDIO_MP3`/`MARKS_JSONL` and that is a claim the product cannot keep:
 * the local fixture provider emits AAC in `.m4a` because macOS `afconvert` does
 * not encode MP3, and only M10's Polly makes the name true. A type that lies
 * about its own contents is worse than one that says less.
 *
 * The real format lives in the asset's `storageKey` extension, which is already
 * how the app answers this question — `audioExtensionFor` parses the path and
 * allowlists the result, precisely because "a file named for a format it is not
 * stops opening".
 */
export const ASSET_TYPES = ["AUDIO", "MARKS"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/**
 * Where an asset is in its life.
 *
 * A row exists only once its bytes are written and verified, so there is no
 * "pending" — the asset either is or is not. `DELETING` is the mark half of the
 * two-phase removal §4 requires, and the row goes when removal is confirmed
 * rather than becoming a tombstone nobody reads.
 */
export const ASSET_STATES = ["READY", "DELETING"] as const;
export type AssetState = (typeof ASSET_STATES)[number];

export const EXPORT_FORMATS = [
  "MP3",
  "TXT",
  "JSONL",
  "SRT",
  "VTT",
  "ZIP",
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Which exports a version can produce. Subtitles need valid sentence marks
 * *and* a known duration, so they are absent from `AUDIO_ONLY` and
 * `MARKS_ONLY` alike. FEATURE_ARCHITECTURE.md §6.
 */
export const exportFormatsFor = (
  capability: VersionCapability,
): readonly ExportFormat[] => {
  switch (capability) {
    case "FULL":
      return EXPORT_FORMATS;
    case "AUDIO_ONLY":
      return ["MP3", "TXT", "ZIP"];
    case "MARKS_ONLY":
      return ["JSONL", "TXT", "ZIP"];
    case "UNAVAILABLE":
      return ["TXT"];
  }
};

/** Reader themes. The one sanctioned deviation from stock shadcn. D026. */
export const READER_THEMES = ["light", "dark", "sepia", "system"] as const;
export type ReaderTheme = (typeof READER_THEMES)[number];

/**
 * The accounting events an append-only ledger records. ARCHITECTURE.md §7.
 *
 * `CORRECTION` has **no writer yet** — nothing in M06 discovers that a settled
 * figure was wrong. It stays in the enum, and therefore in the CHECK, because a
 * constraint narrower than its own enum is how `audio_versions.capability` came
 * to reject the first valid row that used a third value.
 *
 * The distinction that carries the money:
 *
 *  - **SETTLE** — the reservation was spent, and that includes a *failed* stage:
 *    the provider charges for the call it made, and §4 keeps that consumed
 *    rather than returning it. This is the one most systems get wrong.
 *  - **RELEASE** — given back, because nothing was submitted. Cancellation, and
 *    nothing else.
 *
 * A stage whose outcome is unknown produces neither, and the money stays
 * reserved until evidence arrives: §5's "do not release reservations merely
 * because local timeout elapsed".
 */
export const LEDGER_EVENT_KINDS = [
  "RESERVE",
  "SETTLE",
  "RELEASE",
  "CORRECTION",
] as const;
export type LedgerEventKind = (typeof LEDGER_EVENT_KINDS)[number];

/**
 * The header carrying a mock identity until Clerk arrives at M09.
 *
 * In `shared` because both halves need the same string and neither can import
 * the other: the browser cannot pull in `@readalong/server` without dragging
 * Prisma and `pg` into its bundle. A literal on each side is the same drift this
 * file already removes for the error maps below — rename it on one side and
 * every request silently becomes a 401.
 *
 * The header is only ever *honoured* when the server's own `MOCK_IDENTITY` flag
 * is set. Naming it here grants nothing.
 */
export const MOCK_IDENTITY_HEADER = "x-mock-identity";

/**
 * Error codes the UI branches on. The HTTP status alone is not enough: 409 is
 * both an idempotency conflict and a quota rejection, and those need different
 * screens. ARCHITECTURE.md §8.
 */
export const API_ERROR_CODES = [
  "UNAUTHENTICATED",
  "NOT_ALLOWED",
  "NOT_FOUND",
  "IDEMPOTENCY_CONFLICT",
  "QUOTA_EXCEEDED",
  "STORAGE_EXCEEDED",
  "CONCURRENCY_EXCEEDED",
  /**
   * The same recording is already being made.
   *
   * Distinct from `CONCURRENCY_EXCEEDED`, which is about how many jobs may run
   * at once: this one refuses a *duplicate* of work in flight, however few are
   * running. Waiting is the remedy for both, but only one of them is a mistake.
   */
  "DUPLICATE_IN_FLIGHT",
  "PAYLOAD_TOO_LARGE",
  "VALIDATION_FAILED",
  "RATE_LIMITED",
  "GENERATION_DISABLED",
  "DELIVERY_DISABLED",
  "DEPENDENCY_UNAVAILABLE",
  "RETRY_NOT_ELIGIBLE",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/**
 * The HTTP status each code answers with.
 *
 * Here rather than beside a handler because from M05 there are **two**
 * implementations of `/api/v1` — the mock service worker and real route
 * handlers over Prisma — and a client cannot be asked to care which one
 * answered. A code that is 409 in one and 422 in the other is precisely the
 * drift keeping the mock was supposed to risk and nothing else was supposed to
 * allow.
 */
export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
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
 * Whether trying again could succeed.
 *
 * The server's judgement, stated per code and not derived from the status.
 * `QUOTA_EXCEEDED` and `IDEMPOTENCY_CONFLICT` are both 409 and differ here,
 * which is the entire reason the field exists.
 */
export const API_ERROR_RETRYABLE: Record<ApiErrorCode, boolean> = {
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
