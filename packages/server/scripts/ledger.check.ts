import { admitDraft } from "@readalong/shared/text";
import { outstandingFromLedger } from "@readalong/shared/usage";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { admitGeneration } from "../src/repositories/admission.ts";
import { reportBudget } from "../src/repositories/budget.ts";
import {
  completeStageWithAsset,
  claimStage,
  failStage,
} from "../src/repositories/claim.ts";
import { readLedger } from "../src/repositories/ledger.ts";
import { retryStage } from "../src/repositories/retry.ts";
import { createDocument } from "../src/repositories/writes.ts";

/**
 * The append-only account, and the invariant it exists to make checkable.
 *
 * `outstandingFromLedger` has been in `packages/shared` since M04 with a
 * docblock saying "over a complete ledger this must equal the
 * `reservedMicrodollars` the usage summary reports... a test holds the two
 * together". No test did, because until now there was no ledger — the entries
 * were derived from the jobs, so holding them against a figure also derived from
 * the jobs would have compared a derivation with itself.
 *
 * Now the events are rows written by admission, retry and the worker, and the
 * figures are still derived from the jobs. The two are independent, which is
 * what makes agreement worth asserting.
 */

const OWNER = "user_mock_ledger_check";

let ownerId = "";

const fixture = async () => {
  const admitted = await admitDraft("Ledger", "Words to account for.");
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
  if (!outcome.ok || outcome.kind !== "admitted") {
    throw new Error("fixture generation was not admitted");
  }
  return { documentId: document.id, jobId: outcome.jobId };
};

/** This owner's events only, so other accounts' rows cannot affect a sum. */
const ownEvents = () =>
  prisma.usageLedgerEvent.findMany({
    where: { owner: { mockIdentity: OWNER } },
    select: { kind: true, microdollars: true, stageType: true, attempt: true },
    orderBy: [{ stageType: "asc" }, { attempt: "asc" }, { kind: "asc" }],
  });

beforeEach(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ownerId = owner.id;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  await prisma.$disconnect();
});

describe("admission", () => {
  it("records one reservation per stage, not one per job", async () => {
    const { jobId } = await fixture();

    // Per stage, because that is the unit a retry adds to. A single job-level
    // event could not be followed by one for the retried stage without the two
    // disagreeing about what the job had committed.
    expect(await ownEvents()).toEqual([
      { kind: "RESERVE", microdollars: 2_000, stageType: "AUDIO", attempt: 1 },
      { kind: "RESERVE", microdollars: 2_000, stageType: "MARKS", attempt: 1 },
    ]);

    const job = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { reservedMicrodollars: true },
    });
    // The events add up to what the job says it committed. This is the whole
    // point of recording them per stage.
    expect(2_000 + 2_000).toBe(job.reservedMicrodollars);
  });

  it("writes the events in the transaction that creates the job", async () => {
    // Not separately. An event committed apart from the reservation it describes
    // is an account that disagrees with the jobs the moment either half fails,
    // and nothing afterwards can tell which was right.
    //
    // Asserted by absence: a refused admission leaves no event behind.
    const { jobId } = await fixture();
    const before = await ownEvents();

    // Same document, same voice, same snapshot: refused as a duplicate in
    // flight, having reserved nothing.
    const document = await prisma.generationJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { documentId: true, snapshotId: true },
    });
    const snapshot = await prisma.contentSnapshot.findUniqueOrThrow({
      where: { id: document.snapshotId },
      select: { text: true, hash: true, normalizationVersion: true },
    });
    const refused = await admitGeneration({
      ownerId,
      documentId: document.documentId,
      voiceId: "Joanna",
      languageCode: "en-US",
      canonicalText: snapshot.text,
      snapshotHash: snapshot.hash,
      normalizationVersion: snapshot.normalizationVersion,
      codePointCount: 20,
      utf8ByteCount: 20,
      reservedMicrodollars: 4_000,
      estimatedDurationMs: 30_000,
      idempotencyKey: null,
      requestFingerprint: "second",
    });

    expect(refused.ok).toBe(false);
    expect(await ownEvents()).toEqual(before);
  });
});

describe("outcomes", () => {
  it("settles a succeeded stage", async () => {
    const { jobId } = await fixture();
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await completeStageWithAsset({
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
        storageKey: `owners/${ownerId}/jobs/${jobId}/settled`,
        sizeBytes: 10,
        checksum: "sha-settled",
      },
    });

    const settled = (await ownEvents()).filter(
      (event) => event.kind === "SETTLE",
    );
    expect(settled).toEqual([
      {
        kind: "SETTLE",
        microdollars: 2_000,
        stageType: claimed.type,
        attempt: 1,
      },
    ]);
  });

  it("settles a FAILED stage rather than releasing it", async () => {
    // §4's surprising half, and the one most systems get wrong: the provider
    // charges for the call it made, so a failure spends its reservation. The
    // budget already counts FAILED as consumed — a hole that was fixed there
    // once — and the ledger has to agree, or the page and the decision that
    // spends money part ways.
    await fixture();
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await failStage({
      ownerId: claimed.ownerId,
      jobId: claimed.jobId,
      stageId: claimed.stageId,
      stage: claimed.type,
      attempt: claimed.attempt,
      diagnosticCode: "SYNTHESIS_FAILED",
    });

    const kinds = (await ownEvents()).map((event) => event.kind);
    expect(kinds).toContain("SETTLE");
    expect(kinds).not.toContain("RELEASE");
  });

  it("records a retry's reservation as its own event", async () => {
    // The gap this slice exists to close. `reservedMicrodollars` is a running
    // total, so a retried job showed one lump entry dated at acceptance and the
    // retry — the thing that actually committed more money — showed nothing.
    const { jobId } = await fixture();
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await failStage({
      ownerId: claimed.ownerId,
      jobId: claimed.jobId,
      stageId: claimed.stageId,
      stage: claimed.type,
      attempt: claimed.attempt,
      diagnosticCode: "SYNTHESIS_FAILED",
    });

    const retried = await retryStage({
      ownerId,
      jobId,
      stage: claimed.type,
    });
    expect(retried.ok).toBe(true);

    const reserves = (await ownEvents()).filter(
      (event) => event.kind === "RESERVE" && event.stageType === claimed.type,
    );
    // Two reservations of the same stage, at different attempts — which a single
    // job-level total cannot express.
    expect(reserves.map((event) => event.attempt)).toEqual([1, 2]);
  });
});

describe("the operation key", () => {
  it("makes a repeated write a no-op rather than double accounting", async () => {
    // §4 asks for unique operation keys so that at-least-once delivery — which
    // is what SQS gives at M09 — cannot bill twice. Asserted by settling the
    // same stage and attempt twice.
    const { jobId } = await fixture();
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    const settle = () =>
      failStage({
        ownerId: claimed.ownerId,
        jobId: claimed.jobId,
        stageId: claimed.stageId,
        stage: claimed.type,
        attempt: claimed.attempt,
        diagnosticCode: "SYNTHESIS_FAILED",
      });

    expect(await settle()).toBe("recorded");
    // The second is refused by the attempt guard before it reaches the ledger,
    // which is the belt. The unique key is the braces, and the next case
    // exercises it directly.
    expect(await settle()).toBe("stale");

    const settled = (await ownEvents()).filter(
      (event) => event.kind === "SETTLE",
    );
    expect(settled).toHaveLength(1);
    expect(jobId).toBeTruthy();
  });

  it("refuses a duplicate event written directly", async () => {
    const { jobId } = await fixture();

    // The same key admission already used. Without the unique index this is a
    // second reservation of the same stage and attempt — money committed twice
    // for one piece of work.
    await prisma.usageLedgerEvent.createMany({
      data: [
        {
          ownerId,
          jobId,
          kind: "RESERVE",
          microdollars: 2_000,
          stageType: "AUDIO",
          attempt: 1,
          operationKey: `${jobId}:RESERVE:AUDIO:1`,
        },
      ],
      skipDuplicates: true,
    });

    const reserves = (await ownEvents()).filter(
      (event) => event.kind === "RESERVE" && event.stageType === "AUDIO",
    );
    expect(reserves).toHaveLength(1);
  });
});

describe("the ledger agrees with the budget", () => {
  /** This owner's reserved figure, as `readBudget` derives it. */
  const reservedPerJobs = async () => {
    const budget = await reportBudget();
    return budget.allJobs
      .filter(
        (job) =>
          job.ownerId === ownerId &&
          (job.status === "QUEUED" || job.status === "PROCESSING"),
      )
      .reduce((total, job) => total + job.reservedMicrodollars, 0);
  };

  it("agrees exactly while nothing has settled", async () => {
    /**
     * The invariant `outstandingFromLedger` was written for and could not be
     * tested until now — the entries used to be derived from the jobs, so
     * holding them against a figure also derived from the jobs would have
     * compared a derivation with itself.
     *
     * Scoped to this owner on both sides: the pot is shared, so a global sum
     * compares this account's events against everybody's reservations.
     */
    await fixture();

    expect(outstandingFromLedger(await readLedger(ownerId, 100))).toBe(
      await reservedPerJobs(),
    );
  });

  it("reports less than the derived figure once a stage has settled", async () => {
    /**
     * NOT equality, and this is the case that proved it.
     *
     * `readBudget` derives from jobs, and a job is wholly reserved or wholly
     * consumed — one stage settled and the other still running leaves the job
     * non-terminal, so its whole reservation counts as outstanding. The ledger
     * is per stage and reports the half that genuinely remains.
     *
     * The docblock on `outstandingFromLedger` promised equality until this test
     * was written. The derivation over-reports in the safe direction, which §4
     * asks for: admission refusing slightly early costs a wait, the opposite
     * costs money.
     */
    await fixture();
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");

    await failStage({
      ownerId: claimed.ownerId,
      jobId: claimed.jobId,
      stageId: claimed.stageId,
      stage: claimed.type,
      attempt: claimed.attempt,
      diagnosticCode: "SYNTHESIS_FAILED",
    });

    const outstanding = outstandingFromLedger(await readLedger(ownerId, 100));
    const reserved = await reservedPerJobs();

    expect(outstanding).toBeLessThan(reserved);
    // And by exactly one stage's worth, rather than by some amount — a looser
    // assertion would pass for a ledger that had lost an event.
    expect(reserved - outstanding).toBe(2_000);
  });
});
