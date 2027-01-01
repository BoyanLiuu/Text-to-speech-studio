import type { AssetType } from "@readalong/shared/domain";
import { assetKey } from "../storage/keys.ts";
import { assetStore } from "../storage/resolve.ts";
import type { AssetStore } from "../storage/store.ts";
import {
  claimStage,
  completeStageWithAsset,
  failStage,
  releaseClaim,
  touchStage,
  type ClaimedStage,
} from "../repositories/claim.ts";
import { reportControls } from "../repositories/controls.ts";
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
  /** Claimed, then handed straight back because generation is switched off. */
  | { readonly kind: "paused"; readonly stage: ClaimedStage }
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
  store: assetStore(),
};

/**
 * How often a working stage reports in.
 *
 * Well under the silence the sweep waits for, so an ordinary pause — one slow
 * `say` invocation, a loaded machine — never looks like death. The sweep's
 * threshold is the worker script's to choose; this only has to be small
 * relative to it.
 */
const HEARTBEAT_MS = 15_000;

/**
 * Report in until the work finishes, then stop.
 *
 * A timer rather than a hook inside the provider: the provider is a port with
 * no database and no business having one, and the thing worth knowing is "the
 * worker holding this stage is still running", which the worker is the only
 * party able to say.
 *
 * `unref` so a pending beat cannot keep the process alive after the loop stops.
 */
const beatWhile = async <T>(
  stage: ClaimedStage,
  work: Promise<T>,
): Promise<T> => {
  const timer = setInterval(() => {
    // Caught, not `void`ed. An unawaited rejection — a pooler hiccup, a dropped
    // connection — is an unhandled rejection, and Node ends the process on one:
    // a transient blip during synthesis would kill the worker mid-stage and
    // strand exactly the claim this heartbeat exists to protect.
    //
    // Swallowed rather than escalated, because a missed beat is not a failure.
    // The sweep waits far longer than one interval, so the next beat recovers;
    // only a worker that has genuinely stopped goes quiet for the whole window.
    touchStage({ stageId: stage.stageId, attempt: stage.attempt }).catch(
      (error: unknown) => {
        console.error("[worker] heartbeat failed", error);
      },
    );
  }, HEARTBEAT_MS);
  timer.unref?.();

  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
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

  /**
   * The switch again, immediately before the provider call. §3 asks for exactly
   * this: "recheck generation switch, reservation and persisted attempt
   * immediately before provider request; fail closed."
   *
   * Twice is not redundant. Minutes pass between admission and this moment — a
   * claim waits in the queue, and the stage ahead of it may have been
   * synthesizing for an hour — so this is the check that stands between somebody
   * flipping the switch and a request that costs money. Admission's check is the
   * one that stops the queue growing; this is the one that stops it draining.
   *
   * The stage goes back to PENDING rather than failing. Nothing was attempted,
   * so nothing failed, and a reservation held against a paused product is
   * exactly what the sweep's NEEDS_RECONCILIATION is not for. When the switch
   * comes back, the stage is claimable again with nothing lost.
   */
  const controls = await reportControls();
  if (!controls.generationEnabled) {
    await releaseClaim({ stageId: stage.stageId, attempt: stage.attempt });
    return { kind: "paused", stage };
  }

  let produced: Awaited<ReturnType<typeof produce>>;
  try {
    produced = await beatWhile(stage, produce(stage, dependencies));
  } catch (error) {
    // The message goes to this process's stderr and nowhere persistent.
    console.error(`[worker] ${stage.type} stage failed`, error);
    await failStage({
      ownerId: stage.ownerId,
      jobId: stage.jobId,
      stageId: stage.stageId,
      stage: stage.type,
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
