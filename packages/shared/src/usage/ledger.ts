import type { JobSummary } from "../contracts/index.ts";

/**
 * The recent accounting entries, derived from the jobs themselves.
 *
 * FEATURE_ARCHITECTURE.md §4 asks the usage page for a "recent ledger". In M06 a
 * real ledger table exists and this becomes a read of it; here the jobs *are*
 * the record, and deriving the entries from them keeps the page from being able
 * to disagree with the jobs screen about what happened.
 *
 * Three kinds, and the third is the one most systems omit:
 *
 *  - **reserved** — money committed when a job was admitted.
 *  - **consumed** — the reservation settled against work that happened.
 *  - **released** — the reservation given back, because the work did not.
 *
 * A job whose outcome is unknown produces a `reserved` entry and nothing else,
 * which is the point: the money is still committed, nobody can say whether it
 * was spent, and an entry claiming either would be a guess written into an
 * account.
 */

export type LedgerEntryKind = "reserved" | "consumed" | "released";

export type LedgerEntry = {
  readonly id: string;
  readonly kind: LedgerEntryKind;
  readonly at: string;
  readonly documentTitle: string;
  readonly microdollars: number;
  /** Why this entry exists, in the page's own words. */
  readonly note: string;
};

export const deriveLedger = (
  jobs: readonly JobSummary[],
  limit = 20,
): LedgerEntry[] => {
  const entries: LedgerEntry[] = [];

  for (const job of jobs) {
    /**
     * Retries add to the same job's reservation.
     *
     * `reservedMicrodollars` is a running total: the retry endpoint grows it by
     * one stage's worth each time. A single entry carrying that total and dated
     * the original acceptance claimed the whole sum was committed then, and
     * showed nothing at all for the retry — the one event that added money.
     *
     * The decomposition is not invented here. A job summary carries the number
     * of attempts per stage but not what a stage costs, so the honest entry is
     * the total with the retries named, rather than a guessed split across
     * timestamps this module cannot know. M06's real ledger records each
     * reservation as it happens and this stops being derived at all.
     */
    const retries = job.stages.reduce(
      (total, stage) => total + Math.max(0, stage.attempt - 1),
      0,
    );

    entries.push({
      id: `${job.id}:reserved`,
      kind: "reserved",
      at: job.createdAt,
      documentTitle: job.documentTitle,
      microdollars: job.reservedMicrodollars,
      note:
        retries === 0
          ? "Reserved when the generation was accepted."
          : `Reserved at acceptance plus ${retries} ${retries === 1 ? "retry" : "retries"}, which each commit another stage's worth.`,
    });

    switch (job.status) {
      case "SUCCEEDED":
        entries.push({
          id: `${job.id}:consumed`,
          kind: "consumed",
          at: job.updatedAt,
          documentTitle: job.documentTitle,
          microdollars: job.reservedMicrodollars,
          note: "Both stages succeeded, so the reservation settled in full.",
        });
        break;

      case "PARTIAL":
        // The whole reservation is consumed, not half of it: both stages were
        // submitted and the provider charges for what it did, so a partial
        // result is a partial *product*, not a partial bill. Showing half here
        // would make the page disagree with the money.
        entries.push({
          id: `${job.id}:consumed`,
          kind: "consumed",
          at: job.updatedAt,
          documentTitle: job.documentTitle,
          microdollars: job.reservedMicrodollars,
          note: "One stage produced nothing usable, but both were submitted and both are billed.",
        });
        break;

      case "FAILED":
      case "CANCELLED":
        entries.push({
          id: `${job.id}:released`,
          kind: "released",
          at: job.updatedAt,
          documentTitle: job.documentTitle,
          microdollars: job.reservedMicrodollars,
          note:
            job.status === "CANCELLED"
              ? "Cancelled before anything was submitted."
              : "The generation failed, so the reservation was given back.",
        });
        break;

      case "NEEDS_RECONCILIATION":
      case "QUEUED":
      case "PROCESSING":
        // Still committed. No second entry, deliberately — see the note above.
        break;
    }
  }

  // Newest first, with a stable tiebreak so two entries sharing a timestamp —
  // a job that succeeded in under a second — do not swap places between reloads.
  return entries
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
    .slice(0, limit);
};

/**
 * What the ledger says is still outstanding.
 *
 * Exported so the page can be checked against itself: over a **complete** ledger
 * this must equal the `reservedMicrodollars` the usage summary reports, and a
 * page showing a ledger that does not add up to its own headline figure is worse
 * than one showing neither. A test holds the two together.
 *
 * Over the truncated list the page displays it means nothing — the oldest
 * entries are missing — which is why the page shows the summary's figure as the
 * headline and the ledger only as recent history.
 */
export const outstandingFromLedger = (
  entries: readonly LedgerEntry[],
): number =>
  entries.reduce((total, entry) => {
    if (entry.kind === "reserved") return total + entry.microdollars;
    return total - entry.microdollars;
  }, 0);
