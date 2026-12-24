import type { AssetType } from "@readalong/shared/domain";
import { assetKey } from "../storage/keys.ts";
import { filesystemAssetStore, type AssetStore } from "../storage/store.ts";
import {
  claimStage,
  completeStageWithAsset,
  failStage,
  type ClaimedStage,
} from "../repositories/claim.ts";
import { sayProvider } from "./say-provider.ts";
import type { SpeechProvider } from "./provider.ts";

/**
 * One stage, start to finish: claim, synthesize, store, record.
 *
 * The order is the design. Bytes are written **before** the stage is recorded as
 * succeeded and after the attempt is claimed, so the three failure windows are
 * each survivable:
 *
 *  - crash after claiming, before synthesis — the stage sits in SUBMITTING and
 *    is recovered by the sweep M06's successor adds; nothing was paid for;
 *  - crash after writing bytes, before recording — the asset is orphaned on
 *    disk with no row, and nothing points at it. Wasted space, never a
 *    recording the reader can half-open;
 *  - the attempt moved on while synthesizing — `completeStageWithAsset` answers
 *    `stale` and the bytes just written are deleted, because the key belongs to
 *    the recording and a second attempt will write its own.
 *
 * The opposite order — record first, write after — produces the one thing that
 * must not happen: a SUCCEEDED stage whose asset does not exist, which the
 * reader opens and fails on.
 */

export type StageReport =
  | { readonly kind: "idle" }
  | { readonly kind: "recorded"; readonly stage: ClaimedStage }
  | { readonly kind: "stale"; readonly stage: ClaimedStage }
  | {
      readonly kind: "failed";
      readonly stage: ClaimedStage;
      readonly diagnosticCode: string;
    };

export type WorkerDependencies = {
  readonly provider: SpeechProvider;
  readonly store: AssetStore;
};

export const defaultDependencies: WorkerDependencies = {
  provider: sayProvider,
  store: filesystemAssetStore,
};

/**
 * A short machine code for a failure, never the provider's own words.
 *
 * §10 forbids content in logs, and a diagnostic built from an exception message
 * is the easiest way to put a sentence of somebody's document into one. The
 * message is dropped here deliberately; the worker prints it to its own stderr,
 * which is a developer's terminal and not a stored record.
 */
const SYNTHESIS_FAILED = "SYNTHESIS_FAILED";

const produce = async (
  stage: ClaimedStage,
  { provider }: WorkerDependencies,
) => {
  const request = {
    text: stage.text,
    voiceId: stage.voiceId,
    languageCode: stage.languageCode,
  };

  if (stage.type === "AUDIO") {
    const audio = await provider.synthesizeAudio(request);
    return {
      bytes: audio.bytes,
      extension: audio.extension,
      durationMs: audio.durationMs,
    };
  }

  const marks = await provider.synthesizeMarks(request);
  if (marks.length === 0) {
    // §5: "only an empty result degrades the version to audio-only". An empty
    // JSONL is not an asset — the `size_bytes > 0` CHECK says so — and the
    // honest outcome is a failed MARKS stage beside a succeeded AUDIO one,
    // which aggregates to PARTIAL and plays without highlighting.
    throw new Error("no marks: the text contains no words to time");
  }

  // JSONL, one mark per line, which is the format `parseMarks` reads and the
  // export panel ships verbatim.
  const bytes = new TextEncoder().encode(
    `${marks.map((mark) => JSON.stringify(mark)).join("\n")}\n`,
  );
  return { bytes, extension: "jsonl", durationMs: undefined };
};

/**
 * Take one stage if there is one, and see it through.
 *
 * Returns rather than throws for every outcome a stage can legitimately have,
 * so the loop around it stays a loop. Only a broken *worker* — a database that
 * cannot be reached — escapes as an exception.
 */
export const runOneStage = async (
  dependencies: WorkerDependencies = defaultDependencies,
): Promise<StageReport> => {
  const stage = await claimStage();
  if (stage === null) return { kind: "idle" };

  let produced: Awaited<ReturnType<typeof produce>>;
  try {
    produced = await produce(stage, dependencies);
  } catch (error) {
    // The message goes to this process's stderr and nowhere persistent.
    console.error(`[worker] ${stage.type} stage failed`, error);
    await failStage({
      stageId: stage.stageId,
      attempt: stage.attempt,
      diagnosticCode: SYNTHESIS_FAILED,
    });
    return { kind: "failed", stage, diagnosticCode: SYNTHESIS_FAILED };
  }

  // No mapping: `ASSET_TYPES` and `STAGE_TYPES` are the same two names, because
  // a stage produces exactly one asset and giving them separate vocabularies
  // would mean translating at every boundary for nothing. The annotation is
  // what keeps that from being an accident — if either enum moves, this breaks.
  const assetType: AssetType = stage.type;
  const key = assetKey({
    ownerId: stage.ownerId,
    jobId: stage.jobId,
    type: assetType,
    extension: produced.extension,
  });

  const stored = await dependencies.store.put(key, produced.bytes);

  const outcome = await completeStageWithAsset({
    stageId: stage.stageId,
    attempt: stage.attempt,
    jobId: stage.jobId,
    stage: stage.type,
    ownerId: stage.ownerId,
    documentId: stage.documentId,
    snapshotId: stage.snapshotId,
    voiceId: stage.voiceId,
    languageCode: stage.languageCode,
    success: {
      assetType,
      storageKey: key,
      sizeBytes: stored.sizeBytes,
      checksum: stored.checksum,
      durationMs: produced.durationMs,
    },
  });

  if (outcome === "stale") {
    // Nothing points at these bytes and nothing will: the attempt that owns
    // this key has moved on and will write its own. Left behind, they are
    // storage charged to a quota with no row to release it.
    await dependencies.store.remove(key);
    return { kind: "stale", stage };
  }

  return { kind: "recorded", stage };
};
