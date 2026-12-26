/**
 * Every configurable limit the product enforces, in one place, so the mock API
 * and the real API cannot disagree about them.
 *
 * Sources: ARCHITECTURE.md §10 (cost and security) and FEATURE_ARCHITECTURE.md
 * §2 and §4. Values marked "proposed" in those documents are proposed here too —
 * they are planning targets, not measured or provider-verified numbers, and
 * several must be re-checked against Polly's actual limits before M10.
 */

/** Money is integer microdollars everywhere. Never a float. */
export const MICRODOLLARS_PER_DOLLAR = 1_000_000;

export const COST = {
  /** Authoritative global synthesis cap per calendar month. ARCHITECTURE.md §10. */
  monthlySynthesisCapMicrodollars: 4 * MICRODOLLARS_PER_DOLLAR,
  /**
   * Planning rate per billed character, per stage. Audio and marks are two
   * stages over the same text, so a character costs 8 when both are generated.
   * FEATURE_ARCHITECTURE.md §4. Not a quoted price.
   */
  microdollarsPerBilledCharacterPerStage: 4,
  /** New input characters the cap buys before any retry. */
  newInputCharacterAllowance: 500_000,
  /** Storage allowance, including reservations and transient copies. */
  storageQuotaBytes: 1024 * 1024 * 1024,
} as const;

export const RATE = {
  /** New jobs per user per day. */
  jobsPerUserPerDay: 20,
  /** Proposed: job submissions per user per minute. */
  submissionsPerUserPerMinute: 5,
  /** Simultaneous jobs for one user. */
  concurrentJobsPerUser: 2,
  /** Simultaneous jobs across all users. */
  concurrentJobsGlobal: 3,
  /** Proposed: signed URL issuances per user per minute. */
  signedUrlsPerUserPerMinute: 30,
} as const;

export const TEXT = {
  /** Raw upload ceiling, checked before any decode. */
  maxRawFileBytes: 1024 * 1024,
  /** Unicode code points after canonical normalization — not UTF-16 length. */
  maxNormalizedCodePoints: 100_000,
  /** UTF-8 byte ceiling after normalization. */
  maxNormalizedUtf8Bytes: 400 * 1024,
  /** Proposed title ceiling, in code points. */
  maxTitleCodePoints: 200,
  /** Polly billed-character ceiling for the synchronous path. */
  providerSyncBilledCharacterLimit: 3_000,
  /** Polly billed-character ceiling for the asynchronous task path. */
  providerAsyncBilledCharacterLimit: 100_000,
} as const;

export const DELIVERY = {
  /** Maximum validity of a presigned GET. ARCHITECTURE.md §10. */
  signedUrlMaxSeconds: 15 * 60,
} as const;

export const POLLING = {
  /** Active-job poll interval. Batched, paused when hidden or offline. D022. */
  activeJobsIntervalMs: 5_000,
  /** Title search debounce. ARCHITECTURE.md §8. */
  searchDebounceMs: 300,
} as const;

/**
 * Export ceilings, from FEATURE_ARCHITECTURE.md §6's "proposed warning 50 MB,
 * max ZIP source 100 MB".
 *
 * Source bytes, not output bytes. §6 notes that "output + scratch memory can
 * exceed inputs" — an archive is built by holding every entry and then the
 * finished zip, so the peak is roughly twice what went in, and a phone is where
 * that bites. These are the inputs because the inputs are what can be checked
 * before committing the memory.
 */
export const EXPORT_LIMITS = {
  /** Above this the UI warns before starting, and still lets it run. */
  warnBytes: 50 * 1024 * 1024,
  /** Above this an export is refused rather than attempted. */
  maxSourceBytes: 100 * 1024 * 1024,
} as const;

export const PAGINATION = {
  defaultPageSize: 20,
  maxPageSize: 100,
} as const;

/**
 * Worst-case cost of synthesizing `billedCharacters` as both audio and marks,
 * in microdollars. This is what admission reserves — the actual provider charge
 * is reconciled later and may differ, so a reservation is deliberately not an
 * estimate of the final bill.
 */
export const reserveMicrodollars = (billedCharacters: number): number =>
  billedCharacters * COST.microdollarsPerBilledCharacterPerStage * 2;

/** Microdollars as `$0.0000`. Display only; never round before accounting. */
export const formatMicrodollars = (micros: number): string =>
  `$${(micros / MICRODOLLARS_PER_DOLLAR).toFixed(4)}`;
export * from "./period.ts";
