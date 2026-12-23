import { COST } from "@readalong/shared/limits";
import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { admitGeneration } from "../src/repositories/admission.ts";
import { retryStage } from "../src/repositories/retry.ts";
import { createDocument } from "../src/repositories/writes.ts";

/**
 * Retrying a stage, which is the other place this milestone spends money.
 *
 * Two rules carry the weight. **Only a confirmed failure may be retried** — a
 * stage whose outcome is unknown could already have been paid for, and
 * retrying it would pay again. And **each retry costs one stage's worth**, taken
 * from the figure fixed at creation rather than by halving a total that already
 * includes earlier retries.
 */

const OWNER = "user_mock_retry_check";
let ownerId = "";
let jobId = "";
let perStage = 0;

const fail = async (type: "AUDIO" | "MARKS") => {
  await prisma.generationStage.updateMany({
    where: { jobId, type },
    data: { state: "FAILED", diagnosticCode: "PROVIDER_REJECTED" },
  });
};

beforeEach(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ownerId = owner.id;

  const admitted = await admitDraft("Retry", "Text for the retry tests.");
  if (!admitted.ok) throw new Error("fixture refused");
  const document = await createDocument({
    ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });

  const outcome = await admitGeneration({
    ownerId,
    documentId: document.id,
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
  if (!outcome.ok || outcome.kind !== "admitted")
    throw new Error("not admitted");
  jobId = outcome.jobId;

  const job = await prisma.generationJob.findUniqueOrThrow({
    where: { id: jobId },
    select: { perStageMicrodollars: true },
  });
  perStage = job.perStageMicrodollars;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  await prisma.$disconnect();
});

describe("retryStage", () => {
  it("refuses a stage that has not failed", async () => {
    // PENDING. A stage can only be retried once it has definitely failed.
    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: false, code: "RETRY_NOT_ELIGIBLE" });
  });

  it("refuses a stage whose outcome is unknown, and says why", async () => {
    // The state most systems refuse to model. Retrying could pay the provider
    // twice for one synthesis, so it is refused on the server and not merely
    // hidden in the UI.
    await prisma.generationStage.updateMany({
      where: { jobId, type: "AUDIO" },
      data: { state: "NEEDS_RECONCILIATION" },
    });

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: false, code: "RETRY_NOT_ELIGIBLE" });
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.message).toMatch(/pay for the same synthesis twice/);
  });

  it("restarts a failed stage and charges one stage's worth", async () => {
    await fail("AUDIO");
    const before = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: true });

    const stage = await prisma.generationStage.findFirstOrThrow({
      where: { jobId, type: "AUDIO" },
    });
    // Back to the start of its lifecycle, one attempt further on, with the
    // previous failure's diagnosis cleared.
    expect(stage.state).toBe("PENDING");
    expect(stage.attempt).toBe(2);
    expect(stage.diagnosticCode).toBeNull();

    const after = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });
    expect(after.reservedMicrodollars - before.reservedMicrodollars).toBe(
      perStage,
    );
  });

  it("charges the same for the second retry as for the first", async () => {
    // The bug this guards: halving `reservedMicrodollars` charged each retry
    // half as much again as the one before, because that total already includes
    // every earlier retry.
    await fail("AUDIO");
    const start = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });

    await retryStage({ ownerId, jobId, stage: "AUDIO" });
    const afterFirst = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });

    await fail("AUDIO");
    await retryStage({ ownerId, jobId, stage: "AUDIO" });
    const afterSecond = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });

    const first = afterFirst.reservedMicrodollars - start.reservedMicrodollars;
    const second =
      afterSecond.reservedMicrodollars - afterFirst.reservedMicrodollars;
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(first);
  });

  it("refuses a retry the month cannot afford", async () => {
    // BOTH stages, so the job's own status is FAILED and therefore terminal.
    // Failing one leaves it PROCESSING — non-terminal, counted in `reserved`,
    // and the accounting hole this test is about never reached. The first
    // version failed only AUDIO and passed with `FAILED` removed from
    // `consumed`, which is the mutation it exists to catch.
    await fail("MARKS");
    // The arithmetic nothing covered. A FAILED job is terminal, so until
    // failures were counted as consumed its reservation left the accounting
    // entirely — the usage page showed allowance that had already been spent,
    // and a retry was priced against it.
    await fail("AUDIO");

    // Leave less room than one stage costs. Written the other way round first —
    // `perStage` smaller than what was left — and it passed, correctly: once
    // failures count as consumed the net change of a retry IS one stage's
    // worth, so that case is affordable and the test was asserting a refusal
    // the arithmetic does not owe.
    await prisma.generationJob.update({
      where: { id: jobId },
      data: {
        reservedMicrodollars: COST.monthlySynthesisCapMicrodollars - 100,
        perStageMicrodollars: 200,
      },
    });

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: false, code: "QUOTA_EXCEEDED" });

    const stage = await prisma.generationStage.findFirstOrThrow({
      where: { jobId, type: "AUDIO" },
    });
    expect(stage.state).toBe("FAILED");
  });

  it("refuses a retry for a deleted document", async () => {
    // Jobs outlive their document on purpose, so a deleted document's failed
    // stage still appears on the dashboard. Retrying it would reserve money to
    // synthesize text the library no longer has.
    await fail("AUDIO");
    const job = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { documentId: true },
    });
    await prisma.document.update({
      where: { id: job.documentId },
      data: { deletedAt: new Date() },
    });

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("refuses a retry that would exceed the at-once limit", async () => {
    // A retry puts a job back into the running set, so admission's limit has to
    // apply again. It did not: an owner with two running jobs could retry a
    // third into existence.
    await fail("AUDIO");
    await fail("MARKS");

    const document = await prisma.document.findFirstOrThrow({
      where: { ownerId },
      select: { id: true, currentText: true, currentTextHash: true },
    });

    // Two other jobs, both running.
    for (const voiceId of ["Matthew", "Ivy"]) {
      const snapshot = await prisma.contentSnapshot.findFirstOrThrow({
        where: { documentId: document.id },
      });
      await prisma.generationJob.create({
        data: {
          ownerId,
          documentId: document.id,
          snapshotId: snapshot.id,
          voiceId,
          languageCode: "en-US",
          reservedMicrodollars: 10,
          perStageMicrodollars: 5,
          estimatedDurationMs: 1_000,
          requestFingerprint: `${document.id}:${voiceId}`,
          stages: {
            create: [
              { type: "AUDIO", state: "PENDING" },
              { type: "MARKS", state: "PENDING" },
            ],
          },
        },
      });
    }

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({
      ok: false,
      code: "CONCURRENCY_EXCEEDED",
    });
  });

  it("refuses a retry duplicating a job already in flight", async () => {
    // generate → fail → generate again → retry the old one. Without the guard
    // that leaves two in-flight jobs for the same document, voice and snapshot,
    // each reserving and each synthesizing the same text.
    await fail("AUDIO");
    await fail("MARKS");

    const failed = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { documentId: true, snapshotId: true, voiceId: true },
    });
    await prisma.generationJob.create({
      data: {
        ownerId,
        documentId: failed.documentId,
        snapshotId: failed.snapshotId,
        voiceId: failed.voiceId,
        languageCode: "en-US",
        reservedMicrodollars: 10,
        perStageMicrodollars: 5,
        estimatedDurationMs: 1_000,
        requestFingerprint: "second-attempt",
        stages: {
          create: [
            { type: "AUDIO", state: "PENDING" },
            { type: "MARKS", state: "PENDING" },
          ],
        },
      },
    });

    const outcome = await retryStage({ ownerId, jobId, stage: "AUDIO" });
    expect(outcome).toMatchObject({ ok: false, code: "DUPLICATE_IN_FLIGHT" });
  });

  it("refuses another owner's job without revealing it exists", async () => {
    await fail("AUDIO");
    const stranger = await prisma.user.upsert({
      where: { mockIdentity: `${OWNER}_stranger` },
      update: { allowlisted: true },
      create: { mockIdentity: `${OWNER}_stranger`, allowlisted: true },
    });

    try {
      const outcome = await retryStage({
        ownerId: stranger.id,
        jobId,
        stage: "AUDIO",
      });
      expect(outcome).toMatchObject({ ok: false, code: "NOT_FOUND" });

      // And nothing was charged.
      const stage = await prisma.generationStage.findFirstOrThrow({
        where: { jobId, type: "AUDIO" },
      });
      expect(stage.state).toBe("FAILED");
      expect(stage.attempt).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  });
});
