import { COST, RATE } from "@readalong/shared/limits";
import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { reportBudget } from "../src/repositories/budget.ts";
import {
  admitGeneration,
  type AdmissionInput,
} from "../src/repositories/admission.ts";
import { createDocument } from "../src/repositories/writes.ts";

/**
 * Generation admission, including the thing the mock could never test.
 *
 * Phase 1 counted running jobs by reading local storage, comparing, and writing
 * — correct only because one browser tab was the sole writer. The question this
 * file exists to answer is what happens when there are several, and it is the
 * first test in this project that **cannot pass by accident**: the concurrency
 * case fires simultaneous admissions and asserts that exactly the permitted
 * number win.
 *
 * Fewer concurrent calls than `DATABASE_POOL_MAX` (5). Each transaction holds a
 * connection for its whole life, so firing more than the pool allows would wait
 * on the pool rather than on the lock, and the test would be measuring the wrong
 * queue.
 */

const OWNER = "user_mock_admission_check";

let ownerId = "";
let documentId = "";
let base: AdmissionInput;

const reset = async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });

  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ownerId = owner.id;

  const admitted = await admitDraft("Admission", "Text to be synthesized.");
  if (!admitted.ok) throw new Error("fixture draft refused");
  const document = await createDocument({
    ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });
  documentId = document.id;

  base = {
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
    requestFingerprint: `${documentId}:Joanna`,
  };
};

beforeEach(reset);

afterAll(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  await prisma.$disconnect();
});

describe("admitGeneration", () => {
  it("admits one generation and creates its snapshot and two stages", async () => {
    const outcome = await admitGeneration(base);
    expect(outcome).toMatchObject({ ok: true, kind: "admitted" });

    const job = await prisma.generationJob.findFirstOrThrow({
      where: { ownerId },
      include: { stages: true, snapshot: true },
    });

    // The snapshot comes from admission, which is why none is written when a
    // document is merely saved.
    expect(job.snapshot.hash).toBe(base.snapshotHash);
    expect(job.stages.map((stage) => stage.type).sort()).toEqual([
      "AUDIO",
      "MARKS",
    ]);
    expect(job.stages.every((stage) => stage.state === "PENDING")).toBe(true);
    // Half each, fixed at creation.
    expect(job.perStageMicrodollars).toBe(2_000);
  });

  it("reuses the snapshot when the same text is generated twice", async () => {
    await admitGeneration({ ...base, voiceId: "Joanna" });
    await admitGeneration({ ...base, voiceId: "Matthew" });

    // Two recordings of the same words share one snapshot — the invariant the
    // unique index taught during slice 2a, honoured here rather than relied on.
    expect(await prisma.contentSnapshot.count({ where: { documentId } })).toBe(
      1,
    );
  });

  it("returns the first job for a repeated idempotency key", async () => {
    const key = "same-key-twice";
    const first = await admitGeneration({ ...base, idempotencyKey: key });
    const second = await admitGeneration({ ...base, idempotencyKey: key });

    expect(first).toMatchObject({ ok: true, kind: "admitted" });
    // The second is a replay of the first, not a new job.
    expect(second).toMatchObject({ ok: true, kind: "replayed" });
    if (first.ok && second.ok && "jobId" in first && "jobId" in second) {
      expect(second.jobId).toBe(first.jobId);
    }

    // One job, one reservation. The point of the key.
    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(1);
  });

  it("refuses more than the at-once limit when asked all at once", async () => {
    /**
     * THE test: four simultaneous admissions against a limit of two.
     *
     * Verified load-bearing by deleting `FOR UPDATE` from the admission query —
     * this is the one case that fails, and the count of jobs in the database
     * then disagrees with the outcomes returned, which is money reserved against
     * nothing.
     *
     * A second test used to sit here, holding the owner's row in an outside
     * transaction and asserting that admission blocked. It was deleted for
     * proving nothing: inserting a job takes a `FOR KEY SHARE` lock on the
     * referenced `users` row for the foreign-key check, so admission waits
     * behind the holder whether or not it asks for the lock itself. It passed
     * identically with and without the line it was written to defend.
     *
     * Distinct idempotency keys, or the replay path short-circuits three of
     * these. Distinct **voices** too, and that is newer: the duplicate-in-flight
     * guard refuses a second job for the same document, snapshot and voice, so
     * four requests for one voice are correctly one admission and three
     * duplicates — which is what this test caught when the guard was added, by
     * expecting two admissions and getting one.
     */
    const voices = ["Joanna", "Matthew", "Ivy", "Kendra"];
    const attempts = voices.length;
    const outcomes = await Promise.all(
      voices.map((voiceId, index) =>
        admitGeneration({
          ...base,
          voiceId,
          idempotencyKey: `concurrent-${index}`,
          requestFingerprint: `${documentId}:${voiceId}`,
        }),
      ),
    );

    const admitted = outcomes.filter((outcome) => outcome.ok);
    const refused = outcomes.filter((outcome) => !outcome.ok);

    expect(admitted).toHaveLength(RATE.concurrentJobsPerUser);
    expect(refused).toHaveLength(attempts - RATE.concurrentJobsPerUser);
    for (const outcome of refused) {
      expect(outcome).toMatchObject({ code: "CONCURRENCY_EXCEEDED" });
    }

    // And the database agrees with the answers given. A count that disagrees
    // with the outcomes would mean money reserved against nothing.
    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(
      RATE.concurrentJobsPerUser,
    );
  });

  it("refuses when a recording of this text and voice already exists", async () => {
    const snapshot = await prisma.contentSnapshot.create({
      data: {
        documentId,
        text: base.canonicalText,
        hash: base.snapshotHash,
        normalizationVersion: base.normalizationVersion,
        codePointCount: base.codePointCount,
        byteCount: base.utf8ByteCount,
      },
    });
    const version = await prisma.audioVersion.create({
      data: {
        documentId,
        snapshotId: snapshot.id,
        capability: "FULL",
        voiceId: base.voiceId,
        languageCode: base.languageCode,
        durationMs: 30_000,
        sizeBytes: 1_000,
      },
    });

    const outcome = await admitGeneration(base);
    expect(outcome).toMatchObject({ kind: "cached", versionId: version.id });

    // Nothing started, nothing charged.
    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(0);
  });

  it("refuses a second job for the same text and voice while one runs", async () => {
    // The cache above matches finished versions, and a running job has none —
    // so without this guard a double click creates two jobs for identical
    // output, each reserving the full amount. The client mints a fresh random
    // idempotency key per attempt on purpose, so the key does not catch it.
    const first = await admitGeneration(base);
    expect(first).toMatchObject({ ok: true, kind: "admitted" });

    const second = await admitGeneration({
      ...base,
      idempotencyKey: "a-different-key",
    });
    expect(second).toMatchObject({ ok: false, code: "DUPLICATE_IN_FLIGHT" });

    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(1);
  });

  it("refuses a repeated key that asks for something else", async () => {
    // §8: same owner and key, different request fingerprint. Returning the
    // first job would answer a question nobody asked.
    const key = "reused-for-another-request";
    await admitGeneration({ ...base, idempotencyKey: key });

    const conflicting = await admitGeneration({
      ...base,
      voiceId: "Matthew",
      idempotencyKey: key,
      requestFingerprint: `${documentId}:Matthew`,
    });

    expect(conflicting).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(1);
  });

  it("refuses when the month's budget cannot cover it", async () => {
    // The other check that has to be inside the lock. Asking for more than the
    // whole cap can never be affordable, whatever else is running.
    const outcome = await admitGeneration({
      ...base,
      reservedMicrodollars: COST.monthlySynthesisCapMicrodollars + 1,
    });

    expect(outcome).toMatchObject({ ok: false, code: "QUOTA_EXCEEDED" });
    // Refused means nothing reserved and no slot taken, which is what every
    // refusal message in the UI promises.
    expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(0);
  });

  it("counts an unsettled job's reservation against the budget", async () => {
    // A job awaiting its outcome has money committed to it. Admitting a second
    // one that only fits if the first is ignored is how the cap gets exceeded.
    const first = await admitGeneration({
      ...base,
      // Almost all of what is LEFT, not of the cap: the allowance is shared
      // with everything else in this database, so a figure derived from the cap
      // alone is refused the moment a real recording holds a reservation.
      reservedMicrodollars: (await reportBudget()).available - 10,
    });
    expect(first.ok).toBe(true);

    const second = await admitGeneration({
      ...base,
      voiceId: "Matthew",
      reservedMicrodollars: 100,
    });
    expect(second).toMatchObject({ ok: false, code: "QUOTA_EXCEEDED" });
  });

  it("refuses another owner's document without revealing it exists", async () => {
    const stranger = await prisma.user.upsert({
      where: { mockIdentity: `${OWNER}_stranger` },
      update: { allowlisted: true },
      create: { mockIdentity: `${OWNER}_stranger`, allowlisted: true },
    });

    try {
      const outcome = await admitGeneration({ ...base, ownerId: stranger.id });
      // NOT_FOUND, not a 403 — "that exists but is not yours" confirms the id.
      expect(outcome).toMatchObject({ ok: false, code: "NOT_FOUND" });
      expect(
        await prisma.generationJob.count({ where: { ownerId: stranger.id } }),
      ).toBe(0);
    } finally {
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  });
});
