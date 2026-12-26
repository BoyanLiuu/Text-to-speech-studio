import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { admitGeneration } from "../src/repositories/admission.ts";
import {
  claimStage,
  completeStageWithAsset,
  failStage,
  sweepAbandonedStages,
  touchStage,
} from "../src/repositories/claim.ts";
import { createDocument } from "../src/repositories/writes.ts";
import { runOneStage } from "../src/generation/worker.ts";
import type { AssetStore } from "../src/storage/store.ts";
import type { SpeechProvider } from "../src/generation/provider.ts";

/**
 * The claim, and what the worker does around it.
 *
 * What is NOT here: anything that distinguishes `SKIP LOCKED` from a plain
 * `FOR UPDATE`. Both are correct — without it the second claimer waits, then
 * re-evaluates its `WHERE`, sees SUBMITTING and takes the other stage — so the
 * difference is latency and a thundering herd under many workers, not an
 * outcome. Removing `SKIP LOCKED` leaves every case here passing, which was
 * checked rather than assumed.
 *
 * The provider and the store are **substituted**, deliberately: `say` takes
 * about a second per word and these cases are about the database, not about
 * audio. The real provider has its own test, which runs real synthesis through
 * the reader's own validator — the one thing a fake cannot check. Splitting them
 * that way keeps this file fast enough to assert concurrency, which is the only
 * property here that cannot be reasoned about by reading the code.
 */

const OWNER = "user_mock_worker_check";

let ownerId = "";
let documentId = "";

const reset = async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ownerId = owner.id;

  const admitted = await admitDraft("Worker", "Two words here.");
  if (!admitted.ok) throw new Error("fixture draft refused");
  const document = await createDocument({
    ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });
  documentId = document.id;

  const outcome = await admitGeneration({
    ownerId,
    documentId,
    voiceId: "Joanna",
    languageCode: "en-US",
    canonicalText: admitted.canonicalText,
    snapshotHash: admitted.hash,
    normalizationVersion: admitted.normalizationVersion,
    codePointCount: admitted.codePointCount,
    utf8ByteCount: admitted.utf8ByteCount,
    reservedMicrodollars: 4_000,
    estimatedDurationMs: 30_000,
    idempotencyKey: null,
    requestFingerprint: `${document.id}:Joanna`,
  });
  if (!outcome.ok || outcome.kind !== "admitted") {
    throw new Error("fixture generation was not admitted");
  }
  return outcome.jobId;
};

beforeEach(async () => {
  await reset();
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  await prisma.$disconnect();
});

/** A provider that answers instantly, so these cases measure the database. */
const fakeProvider = (): SpeechProvider => ({
  engine: "test",
  unavailableReason: async () => null,
  interruptedAttemptIsSafeToRedo: true,
  synthesizeAudio: async () => ({
    bytes: new TextEncoder().encode("audio-bytes"),
    extension: "m4a",
    durationMs: 1_234,
  }),
  synthesizeMarks: async () => [
    { time: 0, type: "word", start: 0, end: 3, value: "Two" },
  ],
});

const memoryStore = (): AssetStore & { keys: Set<string> } => {
  const keys = new Set<string>();
  return {
    keys,
    async put(key, bytes) {
      keys.add(key);
      return { sizeBytes: bytes.byteLength, checksum: `sha-${key}` };
    },
    async read() {
      return new Uint8Array();
    },
    async remove(key) {
      keys.delete(key);
    },
    // The worker never reads or seeks; serving is the route's job. Throwing
    // rather than returning something empty, so a future caller that does reach
    // for these finds out here instead of being handed zero bytes.
    async size() {
      throw new Error("the test store does not serve");
    },
    async openRange() {
      throw new Error("the test store does not serve");
    },
  };
};

describe("claimStage", () => {
  it("gives two workers different stages rather than the same one", async () => {
    // The property the whole claim exists for, and the only one here that
    // cannot be established by reading the code. A job has exactly two stages,
    // so two simultaneous claims must return both — not one twice, and not one
    // and a null from a claimer that waited behind the other's lock.
    const [first, second] = await Promise.all([claimStage(), claimStage()]);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first?.stageId).not.toBe(second?.stageId);
    expect([first?.type, second?.type].sort()).toEqual(["AUDIO", "MARKS"]);
  });

  it("hands out the snapshot's text, not the document's current text", async () => {
    // D011: a recording is of its snapshot. If the claim read
    // `documents.current_text`, editing a document mid-generation would
    // synthesize words the marks do not describe.
    const claimed = await claimStage();
    expect(claimed?.text).toBe("Two words here.");

    await prisma.document.update({
      where: { id: documentId },
      data: {
        currentText: "Something else entirely.",
        currentTextHash: "f".repeat(64),
      },
    });

    const other = await claimStage();
    expect(other?.text).toBe("Two words here.");
  });

  it("takes a stage out of PENDING so it is not offered twice", async () => {
    const claimed = await claimStage();
    const row = await prisma.generationStage.findUniqueOrThrow({
      where: { id: claimed?.stageId ?? "" },
      select: { state: true, startedAt: true },
    });

    expect(row.state).toBe("SUBMITTING");
    expect(row.startedAt).not.toBeNull();
  });

  it("answers null when there is nothing pending", async () => {
    await claimStage();
    await claimStage();
    expect(await claimStage()).toBeNull();
  });
});

describe("recording an outcome", () => {
  it("refuses a result whose attempt has moved on", async () => {
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    // A retry overtakes the running attempt: same row, higher number, back to
    // PENDING — and then **claimed again**, so it is SUBMITTING at the new
    // attempt by the time the old result arrives.
    //
    // The re-claim is the whole test. Without it the row is merely PENDING, and
    // `state: "SUBMITTING"` in the `where` rejects the stale result on its own —
    // so the case passed with the attempt guard deleted, which is to say it was
    // testing the state guard and reporting it as the attempt guard. Measured:
    // removing `attempt` from the `where` leaves this failing only in this form.
    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { state: "PENDING", attempt: claimed.attempt + 1 },
    });
    const reclaimed = await claimStage();
    expect(reclaimed?.stageId).toBe(claimed.stageId);
    expect(reclaimed?.attempt).toBe(claimed.attempt + 1);

    const outcome = await completeStageWithAsset({
      stageId: claimed.stageId,
      attempt: claimed.attempt,
      jobId: claimed.jobId,
      stage: claimed.type,
      ownerId: claimed.ownerId,
      documentId: claimed.documentId,
      snapshotId: claimed.snapshotId,
      voiceId: claimed.voiceId,
      languageCode: claimed.languageCode,
      success: {
        assetType: claimed.type === "AUDIO" ? "AUDIO" : "MARKS",
        storageKey: `owners/${claimed.ownerId}/jobs/${claimed.jobId}/stale`,
        sizeBytes: 11,
        checksum: "sha-stale",
      },
    });

    expect(outcome).toBe("stale");
    // And nothing was written: no recording for the old attempt to point at,
    // and the current attempt is left running rather than settled by it.
    expect(await prisma.audioVersion.count({ where: { documentId } })).toBe(0);
    const row = await prisma.generationStage.findUniqueOrThrow({
      where: { id: claimed.stageId },
      select: { state: true, attempt: true },
    });
    expect(row.state).toBe("SUBMITTING");
    expect(row.attempt).toBe(claimed.attempt + 1);
  });

  it("refuses a failure whose attempt has moved on", async () => {
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    // Re-claimed, for the reason the case above explains: PENDING alone is
    // caught by the state guard and proves nothing about the attempt.
    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { state: "PENDING", attempt: claimed.attempt + 1 },
    });
    await claimStage();

    expect(
      await failStage({
        ownerId: claimed.ownerId,
        jobId: claimed.jobId,
        stageId: claimed.stageId,
        stage: claimed.type,
        attempt: claimed.attempt,
        diagnosticCode: "SYNTHESIS_FAILED",
      }),
    ).toBe("stale");
  });
});

describe("runOneStage", () => {
  it("narrows capability from one asset to two as both stages land", async () => {
    const store = memoryStore();
    const dependencies = { provider: fakeProvider(), store };

    const first = await runOneStage(dependencies);
    expect(first.kind).toBe("recorded");

    const afterFirst = await prisma.audioVersion.findFirstOrThrow({
      where: { documentId },
      select: { id: true, capability: true, sizeBytes: true },
    });
    // One stage, so one half of a recording. Which half depends on claim order,
    // and either is a real product state — audio that cannot highlight, or
    // timings with nothing to play.
    expect(["AUDIO_ONLY", "MARKS_ONLY"]).toContain(afterFirst.capability);

    const second = await runOneStage(dependencies);
    expect(second.kind).toBe("recorded");

    const afterSecond = await prisma.audioVersion.findFirstOrThrow({
      where: { documentId },
      select: { id: true, capability: true, sizeBytes: true, durationMs: true },
    });
    // The same recording, not a second one: the first stage to succeed creates
    // it and the second attaches to it.
    expect(afterSecond.id).toBe(afterFirst.id);
    expect(afterSecond.capability).toBe("FULL");
    expect(
      await prisma.asset.count({ where: { audioVersionId: afterSecond.id } }),
    ).toBe(2);
    // Summed from the assets rather than from the last writer, so the quota and
    // the files agree.
    const assets = await prisma.asset.findMany({
      where: { audioVersionId: afterSecond.id },
      select: { sizeBytes: true },
    });
    expect(afterSecond.sizeBytes).toBe(
      assets.reduce((total, asset) => total + asset.sizeBytes, 0),
    );
    // The audio stage measured it; the marks stage must not have cleared it.
    expect(afterSecond.durationMs).toBe(1_234);

    // And the job points at the recording it produced.
    const job = await prisma.generationJob.findFirstOrThrow({
      where: { documentId },
      select: { audioVersionId: true },
    });
    expect(job.audioVersionId).toBe(afterSecond.id);
  });

  it("fails the stage and keeps no asset when the provider throws", async () => {
    const store = memoryStore();
    const provider = fakeProvider();
    const report = await runOneStage({
      store,
      provider: {
        ...provider,
        synthesizeAudio: async () => {
          throw new Error("provider exploded");
        },
        synthesizeMarks: async () => {
          throw new Error("provider exploded");
        },
      },
    });

    expect(report.kind).toBe("failed");
    expect(store.keys.size).toBe(0);
    expect(await prisma.audioVersion.count({ where: { documentId } })).toBe(0);
  });

  it("answers idle when there is nothing to do", async () => {
    await runOneStage({ provider: fakeProvider(), store: memoryStore() });
    await runOneStage({ provider: fakeProvider(), store: memoryStore() });

    expect(
      (await runOneStage({ provider: fakeProvider(), store: memoryStore() }))
        .kind,
    ).toBe("idle");
  });

  it("deletes the bytes it wrote when the attempt moved on mid-synthesis", async () => {
    // The window the worker's ordering exists for: bytes land before the stage
    // is recorded, so a retry that overtook the attempt leaves storage charged
    // to a quota with no row to release it unless the worker cleans up.
    const store = memoryStore();
    const provider = fakeProvider();

    const report = await runOneStage({
      store,
      provider: {
        ...provider,
        // Bumping the attempt *during* synthesis is what a retry does.
        synthesizeAudio: async () => {
          await prisma.generationStage.updateMany({
            where: { state: "SUBMITTING" },
            data: { state: "PENDING", attempt: 2 },
          });
          return {
            bytes: new TextEncoder().encode("audio-bytes"),
            extension: "m4a",
            durationMs: 1_234,
          };
        },
        synthesizeMarks: async () => {
          await prisma.generationStage.updateMany({
            where: { state: "SUBMITTING" },
            data: { state: "PENDING", attempt: 2 },
          });
          return [{ time: 0, type: "word", start: 0, end: 3, value: "Two" }];
        },
      },
    });

    expect(report.kind).toBe("stale");
    expect(store.keys.size).toBe(0);
  });
});

describe("sweepAbandonedStages", () => {
  it("returns a silent stage to PENDING at a higher attempt", async () => {
    // The state that was unrecoverable: a worker killed mid-synthesis left this
    // stage SUBMITTING for good, holding a reservation and blocking
    // DUPLICATE_IN_FLIGHT, with retry refusing anything but a confirmed failure.
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { heartbeatAt: new Date(Date.now() - 600_000) },
    });

    expect(
      await sweepAbandonedStages({ silentForMs: 60_000, safeToRedo: true }),
    ).toBe(1);

    const row = await prisma.generationStage.findUniqueOrThrow({
      where: { id: claimed.stageId },
      select: { state: true, attempt: true, heartbeatAt: true },
    });
    expect(row.state).toBe("PENDING");
    // Bumped, which is what rejects the old worker's result if it ever arrives —
    // two workers writing one recording would otherwise collide on the asset's
    // unique index, after both had done the work.
    expect(row.attempt).toBe(claimed.attempt + 1);
    expect(row.heartbeatAt).toBeNull();

    // And it is claimable again, which is the whole point.
    const again = await claimStage();
    expect(again?.stageId).toBe(claimed.stageId);
  });

  it("leaves a stage whose worker is still reporting", async () => {
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    expect(
      await touchStage({
        stageId: claimed.stageId,
        attempt: claimed.attempt,
      }),
    ).toBe(true);

    expect(
      await sweepAbandonedStages({ silentForMs: 60_000, safeToRedo: true }),
    ).toBe(0);

    const row = await prisma.generationStage.findUniqueOrThrow({
      where: { id: claimed.stageId },
      select: { state: true, attempt: true },
    });
    expect(row.state).toBe("SUBMITTING");
    expect(row.attempt).toBe(claimed.attempt);
  });

  it("parks a paid provider's stage for reconciliation instead", async () => {
    // §3: "crash after paid call before persisting outcome is inherently
    // ambiguous; no exactly-once claim or blind repeat", and §5: "do not release
    // reservations merely because local timeout elapsed". A killed worker may
    // have left a billable task running, so the stage waits for evidence rather
    // than being redone.
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { heartbeatAt: new Date(Date.now() - 600_000) },
    });

    expect(
      await sweepAbandonedStages({ silentForMs: 60_000, safeToRedo: false }),
    ).toBe(1);

    const row = await prisma.generationStage.findUniqueOrThrow({
      where: { id: claimed.stageId },
      select: { state: true, attempt: true, diagnosticCode: true },
    });
    expect(row.state).toBe("NEEDS_RECONCILIATION");
    // The attempt is NOT bumped: nothing is being redone, so there is no new
    // attempt to number.
    expect(row.attempt).toBe(claimed.attempt);
    expect(row.diagnosticCode).toBe("CLAIM_ABANDONED");
  });

  it("refuses a heartbeat from a worker whose attempt was taken over", async () => {
    // The worker's cue that it has lost the stage. Without the attempt in the
    // `where`, a slow worker would keep the reclaimed stage looking busy and
    // the recovery would itself be swept away.
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { heartbeatAt: new Date(Date.now() - 600_000) },
    });
    await sweepAbandonedStages({ silentForMs: 60_000, safeToRedo: true });

    expect(
      await touchStage({
        stageId: claimed.stageId,
        attempt: claimed.attempt,
      }),
    ).toBe(false);
  });

  it("takes only a bounded batch", async () => {
    // §5 asks for bounded batches: a sweep that can take the whole table is a
    // second outage during the first one.
    await claimStage();
    await claimStage();
    await prisma.generationStage.updateMany({
      where: { state: "SUBMITTING" },
      data: { heartbeatAt: new Date(Date.now() - 600_000) },
    });

    expect(
      await sweepAbandonedStages({
        silentForMs: 60_000,
        safeToRedo: true,
        limit: 1,
      }),
    ).toBe(1);
    expect(
      await prisma.generationStage.count({ where: { state: "SUBMITTING" } }),
    ).toBe(1);
  });
});
