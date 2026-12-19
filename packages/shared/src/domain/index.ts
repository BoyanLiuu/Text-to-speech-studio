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

export const ASSET_TYPES = ["AUDIO_MP3", "MARKS_JSONL"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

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

/** Append-only accounting event kinds. ARCHITECTURE.md §7. */
export const LEDGER_EVENT_KINDS = [
  "RESERVE",
  "SETTLE",
  "RELEASE",
  "CORRECTION",
] as const;
export type LedgerEventKind = (typeof LEDGER_EVENT_KINDS)[number];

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
