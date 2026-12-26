import type { LedgerEventKind, StageType } from "@readalong/shared/domain";
import type { LedgerEntry } from "@readalong/shared/usage";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

/**
 * Writing and reading the append-only account.
 *
 * Every write happens **inside the transaction that moves the money**, which is
 * the only thing that makes the record trustworthy: an event committed
 * separately from the reservation it describes is an account that disagrees with
 * the jobs the moment either half fails.
 *
 * The ledger is deliberately not the authority. `readBudget` still derives
 * `reserved` and `consumed` from the jobs, because a derivation cannot drift
 * from what it summarises, and admission spends against that. What the ledger
 * adds is the history a job cannot express — `reservedMicrodollars` is one
 * running total, so a retried generation appeared on the usage page as a single
 * lump entry dated at acceptance, with the retry that actually committed the
 * money showing nothing at all.
 *
 * The two are held together by `outstandingFromLedger`, whose own docblock in
 * `packages/shared` said a test should do this and could not, because there was
 * nothing to test. There is now.
 */

/**
 * The key that makes a repeated write a no-op.
 *
 * §4: "maintain unique ledger operation keys for reserve, settle, release,
 * correction". One event per job, kind, stage and attempt — so a retried
 * completion, a replayed message or a second sweep records its event once. That
 * is what makes an append-only table safe under at-least-once delivery, which is
 * what SQS gives at M09.
 */
const operationKey = (input: {
  jobId: string;
  kind: LedgerEventKind;
  stage: StageType;
  attempt: number;
}): string => `${input.jobId}:${input.kind}:${input.stage}:${input.attempt}`;

export type LedgerWrite = {
  readonly ownerId: string;
  readonly jobId: string;
  readonly kind: LedgerEventKind;
  readonly microdollars: number;
  readonly stage: StageType;
  readonly attempt: number;
};

/**
 * Record one event, or do nothing if it is already recorded.
 *
 * `createMany` with `skipDuplicates` rather than a `create` in a try/catch: the
 * unique key is the idempotency mechanism, and catching its violation would mean
 * deciding whether *this* P2002 was the expected one — a question with a wrong
 * answer. Nothing else on this table is unique, so a skip means exactly "already
 * written".
 *
 * Takes the transaction client, never `prisma`. A caller that reached for the
 * global one would be writing the event outside the transaction that commits the
 * money it describes.
 */
export const recordLedgerEvent = async (
  tx: Prisma.TransactionClient,
  write: LedgerWrite,
): Promise<void> => {
  await tx.usageLedgerEvent.createMany({
    data: [
      {
        ownerId: write.ownerId,
        jobId: write.jobId,
        kind: write.kind,
        microdollars: write.microdollars,
        stageType: write.stage,
        attempt: write.attempt,
        operationKey: operationKey({
          jobId: write.jobId,
          kind: write.kind,
          stage: write.stage,
          attempt: write.attempt,
        }),
      },
    ],
    skipDuplicates: true,
  });
};

/** How a stored kind reads on the page. §4's words, not the table's. */
const DISPLAY: Readonly<Record<LedgerEventKind, LedgerEntry["kind"]>> = {
  RESERVE: "reserved",
  SETTLE: "consumed",
  RELEASE: "released",
  CORRECTION: "corrected",
};

/**
 * The prose, composed on read rather than stored.
 *
 * A note is presentation: storing it would freeze today's wording into an
 * append-only table, where it can never be corrected — and the same event would
 * then read differently depending on when it was written.
 */
/**
 * What an event is about, in the page's words.
 *
 * `null` means the whole job, which the CHECK permits — `stage_type` and
 * `attempt` are null together or neither is. Nothing writes such an event yet;
 * `CORRECTION` is the kind that will, and a correction is the obvious candidate
 * for being about a job rather than one of its stages.
 *
 * Handled rather than defaulted: the first version read `stageType ?? "AUDIO"`
 * and would have described a job-level correction as being about the audio — a
 * row the database holds honestly, rendered as something it is not.
 */
const subjectOf = (stage: StageType | null): string => {
  if (stage === null) return "this generation";
  return stage === "AUDIO" ? "the audio" : "the word timings";
};

const noteOf = (
  kind: LedgerEventKind,
  stage: StageType | null,
  attempt: number | null,
): string => {
  const what = subjectOf(stage);
  const which =
    attempt === null || attempt === 1 ? "" : ` (attempt ${attempt})`;

  switch (kind) {
    case "RESERVE":
      return `Reserved for ${what}${which}.`;
    case "SETTLE":
      // Covers a failed stage too, which is the surprising half: the provider
      // charges for the call it made (§4).
      return `Settled against ${what}${which} — billed whether or not it produced anything usable.`;
    case "RELEASE":
      return `Released: ${what}${which} was never submitted.`;
    case "CORRECTION":
      return `Corrected, after the figure for ${what}${which} was found wrong.`;
  }
};

/**
 * One owner's recent events, newest first.
 *
 * Recent only, and the page says so. `outstandingFromLedger` over a truncated
 * list means nothing — the oldest entries are missing — which is why the usage
 * page shows the summary's figure as the headline and this as history beside it.
 */
export const readLedger = async (
  ownerId: string,
  limit: number,
): Promise<LedgerEntry[]> => {
  const rows = await prisma.usageLedgerEvent.findMany({
    where: { ownerId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: {
      id: true,
      kind: true,
      microdollars: true,
      stageType: true,
      attempt: true,
      createdAt: true,
      job: { select: { document: { select: { title: true } } } },
    },
  });

  return rows.map((row) => {
    const kind = row.kind as LedgerEventKind;

    return {
      id: row.id,
      kind: DISPLAY[kind],
      at: row.createdAt.toISOString(),
      // Joined rather than denormalised: a renamed document would otherwise
      // leave every one of its ledger entries showing the old title.
      documentTitle: row.job.document.title,
      microdollars: row.microdollars,
      note: noteOf(kind, row.stageType as StageType | null, row.attempt),
    };
  });
};
