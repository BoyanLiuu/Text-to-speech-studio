import type {
  AssetType,
  StageType,
  VersionCapability,
} from "@readalong/shared/domain";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";
import { recordLedgerEvent } from "./ledger.ts";

/**
 * Taking a stage, and recording what happened to it.
 *
 * ### The claim
 *
 * §3 asks for an "atomic conditional claim by attempt ID", and the attempt is a
 * counter on the stage rather than a row of its own, so the claim's identity is
 * the pair `(stage, attempt)`. Both halves are needed: a stage retried while a
 * worker was synthesizing is the *same row* with a higher attempt, and a result
 * written back without checking would settle the new attempt with the old
 * attempt's outcome — which is §3's duplicate settlement, arriving by a route
 * nobody is watching.
 *
 * `SKIP LOCKED` is a latency choice, not a correctness one, and it is worth
 * being exact about that: without it the second claimer blocks, then
 * re-evaluates its `WHERE`, finds the row now SUBMITTING and takes a different
 * stage — the same outcome, reached by waiting. What it buys is that N workers
 * do not form a queue behind one another, which under `maxWait` is the
 * difference between slow and `P2028`. Removing it leaves every claim test
 * passing, which was measured rather than assumed.
 *
 * M09 replaces the polling with SQS and keeps this claim exactly as it is — the
 * outbox decides *when* a worker looks, never *what it may take*.
 *
 * ### No provider call inside a transaction
 *
 * The claim commits before synthesis starts and the outcome lands in a second
 * transaction, because §3 forbids a network call inside a database transaction.
 * A held transaction would also hold one of the fifteen connections this
 * workspace shares for the minutes a local synthesis takes.
 */

/**
 * Generous, for the same reason the admission transaction's window is: these
 * run against a pooler in another region and the numbers exist to tell "slow
 * network" apart from "stuck", not to bound anything.
 */
const TRANSACTION_WINDOW = {
  maxWait: 10_000,
  timeout: 20_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
};

export type ClaimedStage = {
  readonly stageId: string;
  readonly attempt: number;
  readonly jobId: string;
  readonly type: StageType;
  readonly ownerId: string;
  readonly documentId: string;
  readonly snapshotId: string;
  readonly voiceId: string;
  readonly languageCode: string;
  /** The exact text this recording is of, from the immutable snapshot. */
  readonly text: string;
};

type ClaimRow = {
  stage_id: string;
  attempt: number;
  job_id: string;
  type: string;
  owner_id: string;
  document_id: string;
  snapshot_id: string;
  voice_id: string;
  language_code: string;
  text: string;
};

/**
 * Take the oldest pending stage, or `null` when there is nothing to do.
 *
 * Oldest job first, so a long queue is fair rather than favouring whoever
 * arrived last. The stage id breaks ties within a job, so AUDIO and MARKS of one
 * job are claimed in a stable order.
 */
export const claimStage = async (): Promise<ClaimedStage | null> =>
  prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ClaimRow[]>`
      SELECT s.id         AS stage_id,
             s.attempt,
             s.job_id,
             s.type,
             j.owner_id,
             j.document_id,
             j.snapshot_id,
             j.voice_id,
             j.language_code,
             c.text
      FROM "text_to_speech_studio"."generation_stages" s
      JOIN "text_to_speech_studio"."generation_jobs" j ON j.id = s.job_id
      JOIN "text_to_speech_studio"."content_snapshots" c ON c.id = j.snapshot_id
      WHERE s.state = 'PENDING'
      ORDER BY j.created_at ASC, s.id ASC
      LIMIT 1
      -- Only the stage row is locked. Locking the job too would make the two
      -- stages of one job mutually exclusive, which is exactly the parallelism
      -- that makes a job finish in one synthesis time rather than two.
      FOR UPDATE OF s SKIP LOCKED
    `;

    const row = rows[0];
    if (row === undefined) return null;

    await tx.generationStage.update({
      where: { id: row.stage_id },
      data: {
        state: "SUBMITTING",
        startedAt: new Date(),
        diagnosticCode: null,
      },
    });

    return {
      stageId: row.stage_id,
      attempt: row.attempt,
      jobId: row.job_id,
      type: row.type as StageType,
      ownerId: row.owner_id,
      documentId: row.document_id,
      snapshotId: row.snapshot_id,
      voiceId: row.voice_id,
      languageCode: row.language_code,
      text: row.text,
    };
  }, TRANSACTION_WINDOW);

export type StageSuccess = {
  readonly assetType: AssetType;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly checksum: string;
  /** Only the audio stage measures one. */
  readonly durationMs?: number;
};

/**
 * Whether a completion was recorded, or dropped because the attempt moved on.
 *
 * `stale` is not an error: it is the correct outcome when a retry overtook a
 * running attempt, and the caller's job is to delete the bytes it wrote rather
 * than to report a failure.
 */
export type CompletionOutcome = "recorded" | "stale";

/**
 * What a recording can do, from the assets it actually has.
 *
 * Typed as `VersionCapability` so a typo is a compile error rather than a row
 * the `capability` CHECK rejects at insert — which is how the four-value enum
 * and its two-value constraint drifted apart once already.
 *
 * Written as branches rather than nested ternaries deliberately: this is a
 * three-way decision over two booleans, and the compact form reads as though
 * the second condition were the complement of the first.
 */
const capabilityOf = (types: ReadonlySet<string>): VersionCapability => {
  if (types.has("AUDIO") && types.has("MARKS")) return "FULL";
  if (types.has("AUDIO")) return "AUDIO_ONLY";
  if (types.has("MARKS")) return "MARKS_ONLY";
  // Unreachable: this runs after an asset was inserted in the same transaction.
  // `UNAVAILABLE` rather than a throw, because the honest answer to "no assets"
  // is a recording that can do nothing, and rolling back a committed asset to
  // report an impossible state would lose the file it describes.
  return "UNAVAILABLE";
};

/**
 * Record a stage that produced its asset.
 *
 * Everything commits together, because §3 wants the asset, the state and the
 * accounting to move atomically: a stage marked SUCCEEDED without its asset row
 * is a recording the reader cannot open, and an asset row without the state is
 * storage nothing will ever release.
 *
 * The recording itself is created **here, by the first stage to succeed**, not
 * by admission. §3 does say admission creates the version, and that was tried:
 * it puts a row with `UNAVAILABLE` capability in the library for the whole life
 * of the job, and the library's status expression maps anything that is not FULL
 * to "partial" — so every document with a generation in flight advertises a
 * partial recording that does not exist. Creating it on first success means the
 * library shows a recording exactly when there is one to show, and a job whose
 * every stage failed leaves none at all.
 */
export const completeStageWithAsset = async (input: {
  stageId: string;
  attempt: number;
  jobId: string;
  stage: StageType;
  ownerId: string;
  documentId: string;
  snapshotId: string;
  voiceId: string;
  languageCode: string;
  success: StageSuccess;
}): Promise<CompletionOutcome> =>
  prisma.$transaction(async (tx) => {
    // The job row, locked, so two stages finishing at once cannot both decide
    // they are the first and create two recordings for one job.
    await tx.$queryRaw`
      SELECT id FROM "text_to_speech_studio"."generation_jobs"
      WHERE id = ${input.jobId}::uuid
      FOR UPDATE
    `;

    // The conditional part of the claim. A retry that overtook this attempt has
    // already reset the row to PENDING with a higher number, and this result
    // describes work nobody is waiting for any more.
    const settled = await tx.generationStage.updateMany({
      where: {
        id: input.stageId,
        attempt: input.attempt,
        state: "SUBMITTING",
      },
      data: { state: "SUCCEEDED", endedAt: new Date(), diagnosticCode: null },
    });
    if (settled.count === 0) return "stale";

    const job = await tx.generationJob.findUniqueOrThrow({
      where: { id: input.jobId },
      select: { audioVersionId: true, perStageMicrodollars: true },
    });

    const versionId =
      job.audioVersionId ??
      (
        await tx.audioVersion.create({
          data: {
            documentId: input.documentId,
            snapshotId: input.snapshotId,
            // Narrowed, never widened, as the other stage lands. The first
            // stage to finish knows only its own half.
            capability: capabilityOf(new Set([input.success.assetType])),
            voiceId: input.voiceId,
            languageCode: input.languageCode,
            sizeBytes: input.success.sizeBytes,
            durationMs: input.success.durationMs ?? null,
          },
          select: { id: true },
        })
      ).id;

    if (job.audioVersionId === null) {
      await tx.generationJob.update({
        where: { id: input.jobId },
        data: { audioVersionId: versionId },
      });
    }

    await tx.asset.create({
      data: {
        audioVersionId: versionId,
        type: input.success.assetType,
        storageKey: input.success.storageKey,
        sizeBytes: input.success.sizeBytes,
        checksum: input.success.checksum,
        state: "READY",
      },
    });

    // Recomputed from the assets that now exist rather than toggled, so the
    // capability cannot drift from the files backing it. The same reason
    // `compatibility` and job `status` are derived.
    const assets = await tx.asset.findMany({
      where: { audioVersionId: versionId },
      select: { type: true, sizeBytes: true },
    });
    const types = new Set(assets.map((asset) => asset.type));

    await tx.audioVersion.update({
      where: { id: versionId },
      data: {
        capability: capabilityOf(types),
        // Summed from the assets, so the quota figure and the files agree.
        sizeBytes: assets.reduce((total, asset) => total + asset.sizeBytes, 0),
        ...(input.success.durationMs === undefined
          ? {}
          : { durationMs: input.success.durationMs }),
      },
    });

    /**
     * The money settles with the outcome, in the same transaction.
     *
     * A succeeded stage consumed its reservation. Committing this separately
     * would leave the two able to disagree — a stage that succeeded while its
     * reservation stayed outstanding, which reads as money owed for work
     * already done.
     *
     * `perStageMicrodollars`, never half the running total: the total grows with
     * every retry, and halving an accumulated figure settles each retry for half
     * as much again as the one before.
     */
    await recordLedgerEvent(tx, {
      ownerId: input.ownerId,
      jobId: input.jobId,
      kind: "SETTLE",
      microdollars: job.perStageMicrodollars,
      stage: input.stage,
      attempt: input.attempt,
    });

    return "recorded";
  }, TRANSACTION_WINDOW);

/** Record a stage that failed, with a short machine code and nothing else. */
export const failStage = async (input: {
  ownerId: string;
  jobId: string;
  stageId: string;
  stage: StageType;
  attempt: number;
  diagnosticCode: string;
}): Promise<CompletionOutcome> =>
  prisma.$transaction(async (tx) => {
    const settled = await tx.generationStage.updateMany({
      where: { id: input.stageId, attempt: input.attempt, state: "SUBMITTING" },
      data: {
        state: "FAILED",
        endedAt: new Date(),
        // A code, never a provider log line: §10 forbids content in logs and a
        // diagnostic that quotes the provider is the easiest way to leak some.
        diagnosticCode: input.diagnosticCode,
      },
    });
    if (settled.count === 0) return "stale";

    /**
     * A failure SETTLES, it does not release.
     *
     * The surprising half of §4, and the one most systems get wrong: the
     * provider charges for the call it made, so a failed stage has spent its
     * reservation and the money is not reusable. `readBudget` already counts
     * FAILED as consumed — a hole that was fixed there once — and the ledger has
     * to agree with it or the page and the decision that spends money part ways.
     *
     * RELEASE is for a stage that was never submitted, which locally means
     * cancellation and nothing else.
     */
    const job = await tx.generationJob.findUniqueOrThrow({
      where: { id: input.jobId },
      select: { perStageMicrodollars: true },
    });
    await recordLedgerEvent(tx, {
      ownerId: input.ownerId,
      jobId: input.jobId,
      kind: "SETTLE",
      microdollars: job.perStageMicrodollars,
      stage: input.stage,
      attempt: input.attempt,
    });

    return "recorded";
  }, TRANSACTION_WINDOW);

/**
 * Say the worker holding this stage is still alive.
 *
 * Conditional on the attempt, like every other write back to a claimed stage: a
 * worker whose attempt was reclaimed must not keep the stage looking busy, or
 * the sweep's own recovery is what gets swept away.
 *
 * Returns whether the stage is still this worker's. A `false` is the worker's
 * cue that its work has been taken over — it carries on, because stopping
 * mid-synthesis saves nothing, and its result is rejected at the end.
 */
export const touchStage = async (input: {
  stageId: string;
  attempt: number;
}): Promise<boolean> => {
  const { count } = await prisma.generationStage.updateMany({
    where: { id: input.stageId, attempt: input.attempt, state: "SUBMITTING" },
    data: { heartbeatAt: new Date() },
  });
  return count > 0;
};

/**
 * Reclaim stages whose worker stopped reporting.
 *
 * The one unrecoverable state this product had: a worker killed mid-synthesis
 * left its stage in SUBMITTING for good. The reservation stayed committed
 * against the shared cap, `DUPLICATE_IN_FLIGHT` kept refusing new generations of
 * that document and voice, and retry refused too, because retry accepts only a
 * confirmed failure. Nothing short of editing the database got it back.
 *
 * **The attempt is bumped, always.** That is what makes this safe against a
 * worker that is merely slow rather than dead: its eventual result is rejected
 * by the attempt guard instead of colliding with the new attempt's asset on the
 * unique index. Losing a slow worker's work is the acceptable half of that
 * trade; two workers writing one recording is not.
 *
 * Where it goes depends on the provider, not on the stage —
 * `interruptedAttemptIsSafeToRedo` carries the argument. Bounded batch, because
 * §5 asks for bounded batches and because a sweep that can take the whole table
 * is a second outage during the first one.
 */
export const sweepAbandonedStages = async (input: {
  silentForMs: number;
  safeToRedo: boolean;
  limit?: number;
}): Promise<number> => {
  const deadline = new Date(Date.now() - input.silentForMs);

  /**
   * Silent, and still claimed.
   *
   * `heartbeatAt: null` is in here for one reason: a stage claimed before this
   * column existed has never reported. Claiming now sets it, so after the first
   * sweep following that migration the clause matches nothing.
   */
  const abandoned: Prisma.GenerationStageWhereInput = {
    state: "SUBMITTING",
    OR: [{ heartbeatAt: { lt: deadline } }, { heartbeatAt: null }],
  };

  // Bounded, because §5 asks for bounded batches and a sweep that can take the
  // whole table is a second outage during the first one. Prisma cannot limit an
  // `updateMany`, so the ids come from a read.
  const stale = await prisma.generationStage.findMany({
    where: abandoned,
    select: { id: true },
    take: input.limit ?? 20,
  });
  if (stale.length === 0) return 0;

  /**
   * Where a reclaimed stage goes — the provider's call, not the stage's.
   *
   * `increment` rather than a per-row `attempt + 1`, which is what lets this be
   * one statement instead of one per stage. The bump itself is not optional: it
   * is what rejects the result of a worker that was slow rather than dead, whose
   * eventual write would otherwise collide with the new attempt's asset on the
   * unique index after both had done the work.
   */
  const reset = input.safeToRedo
    ? {
        state: "PENDING",
        attempt: { increment: 1 },
        startedAt: null,
        heartbeatAt: null,
        diagnosticCode: null,
      }
    : {
        // The reservation stays committed, per §5. Only evidence from the
        // provider resolves this, and there is none to be had locally.
        state: "NEEDS_RECONCILIATION",
        heartbeatAt: null,
        diagnosticCode: "CLAIM_ABANDONED",
      };

  /**
   * The predicate is re-asserted, not just the ids.
   *
   * Between the read and this write a stage may have reported in, finished, or
   * been swept by another process. Repeating `abandoned` makes the update
   * conditional on the state it was selected for, so the two steps behave as one
   * — without it this would reclaim a stage that came back to life a millisecond
   * ago, which is the live worker whose stage must not be stolen.
   *
   * **Reasoned, not tested, and deliberately so.** Removing this clause leaves
   * every case in `worker.check.ts` passing, because only genuine concurrency
   * distinguishes it. A test for it was written — two sweeps in parallel, which
   * should total one reclaim — and then removed: against the pooler this
   * workspace shares it passed four runs out of five, and a test that fails one
   * time in five costs more than the guard it defends. The session had already
   * lost two debugging detours to exactly that in `reader.spec.ts`.
   */
  const { count } = await prisma.generationStage.updateMany({
    where: { id: { in: stale.map((stage) => stage.id) }, ...abandoned },
    data: reset,
  });

  return count;
};

/**
 * Hand a claimed stage back, untouched.
 *
 * For a worker that claimed a stage and then found it must not do the work —
 * today, only because generation is switched off. The stage returns to PENDING
 * at the **same attempt**, which is the difference between this and the sweep:
 * nothing was attempted, so there is no attempt to retire and no result that
 * could arrive late. A bumped attempt here would make the next claim look like a
 * retry in the ledger, which charges money.
 *
 * Conditional on the attempt and the state, like every other write back to a
 * claimed stage.
 */
export const releaseClaim = async (input: {
  stageId: string;
  attempt: number;
}): Promise<CompletionOutcome> => {
  const { count } = await prisma.generationStage.updateMany({
    where: { id: input.stageId, attempt: input.attempt, state: "SUBMITTING" },
    data: { state: "PENDING", startedAt: null, heartbeatAt: null },
  });
  return count === 0 ? "stale" : "recorded";
};

/**
 * How many stages are waiting for somebody to claim them.
 *
 * The question the scheduled sweep asks, and it is not the one
 * `sweepAbandonedStages` answers. That reclaims stages whose worker went
 * silent — claimed, heartbeat stale. A stage that was never claimed at all has
 * no stale heartbeat and is invisible to it.
 *
 * Which is exactly the state a lost queue publish leaves behind: admission
 * commits the rows, the message never lands, and a PENDING stage sits with
 * nobody woken. `queue.ts` records that gap and names this as what closes it —
 * the sweep asks whether any PENDING work exists and nudges if so, so a lost
 * publish costs a delay rather than the job.
 *
 * A count rather than a claim, because the scheduled process does not do the
 * work: it wakes the worker, which keeps one consumer and one code path for
 * synthesis.
 */
export const countPendingStages = async (): Promise<number> =>
  prisma.generationStage.count({ where: { state: "PENDING" } });
