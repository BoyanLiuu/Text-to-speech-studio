import type {
  AssetType,
  StageType,
  VersionCapability,
} from "@readalong/shared/domain";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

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
      select: { audioVersionId: true },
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

    return "recorded";
  }, TRANSACTION_WINDOW);

/** Record a stage that failed, with a short machine code and nothing else. */
export const failStage = async (input: {
  stageId: string;
  attempt: number;
  diagnosticCode: string;
}): Promise<CompletionOutcome> => {
  const settled = await prisma.generationStage.updateMany({
    where: { id: input.stageId, attempt: input.attempt, state: "SUBMITTING" },
    data: {
      state: "FAILED",
      endedAt: new Date(),
      // A code, never a provider log line: §10 forbids content in logs and a
      // diagnostic that quotes the provider is the easiest way to leak some.
      diagnosticCode: input.diagnosticCode,
    },
  });
  return settled.count === 0 ? "stale" : "recorded";
};
