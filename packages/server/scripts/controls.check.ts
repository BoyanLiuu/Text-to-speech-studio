import { admitDraft } from "@readalong/shared/text";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { admitGeneration } from "../src/repositories/admission.ts";
import { claimStage } from "../src/repositories/claim.ts";
import { readControls, reportControls } from "../src/repositories/controls.ts";
import { retryStage } from "../src/repositories/retry.ts";
import { createDocument } from "../src/repositories/writes.ts";
import { runOneStage } from "../src/generation/worker.ts";
import type { AssetStore } from "../src/storage/store.ts";
import type { SpeechProvider } from "../src/generation/provider.ts";

/**
 * The kill switches, and what "fail closed" actually means.
 *
 * Every case here ends by putting the switches back, in `afterEach` rather than
 * at the end of a test body — these rows are shared with the running
 * application, and a case that failed partway through with generation switched
 * off would leave the product off for whoever looked next.
 */

const OWNER = "user_mock_controls_check";

let ownerId = "";

const setSwitches = (input: {
  generationEnabled?: boolean;
  deliveryEnabled?: boolean;
}) =>
  prisma.runtimeControls.update({ where: { id: "singleton" }, data: input });

const fixture = async () => {
  const admitted = await admitDraft("Controls", "Words behind a switch.");
  if (!admitted.ok) throw new Error("fixture refused");
  const document = await createDocument({
    ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });

  return {
    documentId: document.id,
    input: {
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
    },
  };
};

const fakeProvider = (): SpeechProvider => ({
  engine: "test",
  interruptedAttemptIsSafeToRedo: true,
  unavailableReason: async () => null,
  synthesizeAudio: async () => {
    throw new Error("the provider must not be reached while paused");
  },
  synthesizeMarks: async () => {
    throw new Error("the provider must not be reached while paused");
  },
});

const noStore = (): AssetStore => ({
  put: async () => {
    throw new Error("nothing should be written while paused");
  },
  read: async () => new Uint8Array(),
  remove: async () => undefined,
  size: async () => null,
  openRange: async () => {
    throw new Error("not served here");
  },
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

afterEach(async () => {
  // Always, and in a hook. These rows are the live product's: a case that failed
  // with generation off would otherwise leave it off.
  await setSwitches({ generationEnabled: true, deliveryEnabled: true });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { mockIdentity: OWNER } });
  await prisma.$disconnect();
});

describe("the generation switch", () => {
  it("refuses admission, reserving nothing", async () => {
    const { input, documentId } = await fixture();
    await setSwitches({ generationEnabled: false });

    const outcome = await admitGeneration(input);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("GENERATION_DISABLED");

    // Nothing was committed: no job, so no reservation and no ledger event.
    expect(await prisma.generationJob.count({ where: { documentId } })).toBe(0);
    expect(await prisma.usageLedgerEvent.count({ where: { ownerId } })).toBe(0);
  });

  it("refuses a retry", async () => {
    // A retry commits another stage's worth, so it is a new commitment.
    const { input } = await fixture();
    const admitted = await admitGeneration(input);
    if (!admitted.ok || admitted.kind !== "admitted") {
      throw new Error("fixture generation was not admitted");
    }
    const claimed = await claimStage();
    if (claimed === null) throw new Error("nothing claimed");
    await prisma.generationStage.update({
      where: { id: claimed.stageId },
      data: { state: "FAILED", endedAt: new Date() },
    });

    await setSwitches({ generationEnabled: false });
    const outcome = await retryStage({
      ownerId,
      jobId: admitted.jobId,
      stage: claimed.type,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("GENERATION_DISABLED");
  });

  it("hands a claimed stage back rather than calling the provider", async () => {
    /**
     * The check §3 asks for "immediately before provider request", and the one
     * that matters: minutes pass between admission and this moment, so this is
     * what stands between a flipped switch and a paid request.
     *
     * The provider throws if reached, so this cannot pass by the work merely
     * succeeding quietly.
     */
    const { input } = await fixture();
    expect((await admitGeneration(input)).ok).toBe(true);
    await setSwitches({ generationEnabled: false });

    const report = await runOneStage({
      provider: fakeProvider(),
      store: noStore(),
    });

    expect(report.kind).toBe("paused");

    // Back to PENDING at the SAME attempt. A bumped attempt would make the next
    // claim look like a retry, and a retry charges money.
    const stages = await prisma.generationStage.findMany({
      where: { job: { ownerId } },
      select: { state: true, attempt: true },
    });
    expect(stages.every((stage) => stage.state === "PENDING")).toBe(true);
    expect(stages.every((stage) => stage.attempt === 1)).toBe(true);

    // And it is claimable again once the switch comes back.
    await setSwitches({ generationEnabled: true });
    expect(await claimStage()).not.toBeNull();
  });
});

describe("failing closed", () => {
  it("refuses when the row is missing", async () => {
    /**
     * The inverted default, and the reason this is not a feature flag: a flag
     * that cannot be read usually falls back to the product working without the
     * feature. Here unreadable means refuse.
     *
     * The row is deleted and restored inside this test rather than by the hook,
     * because the hook updates a row that has to exist.
     */
    const { input } = await fixture();
    const saved = await prisma.runtimeControls.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    await prisma.runtimeControls.delete({ where: { id: "singleton" } });

    try {
      expect(await reportControls()).toEqual({
        generationEnabled: false,
        deliveryEnabled: false,
      });

      const outcome = await admitGeneration(input);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.code).toBe("GENERATION_DISABLED");
    } finally {
      await prisma.runtimeControls.create({
        data: {
          id: saved.id,
          generationEnabled: saved.generationEnabled,
          deliveryEnabled: saved.deliveryEnabled,
        },
      });
    }
  });

  it("refuses when the read itself throws", async () => {
    // A dropped connection, a permission problem — anything that is not an
    // answer. Simulated with a client whose query rejects, because the real
    // cause is not reproducible and the behaviour is what matters.
    const broken = {
      runtimeControls: {
        findUnique: () => Promise.reject(new Error("connection lost")),
      },
    } as unknown as Parameters<typeof readControls>[0];

    expect(await readControls(broken)).toEqual({
      generationEnabled: false,
      deliveryEnabled: false,
    });
  });

  it("allows both when the row says so", async () => {
    // The complement, so the cases above are not passing because the switches
    // are never on.
    expect(await reportControls()).toEqual({
      generationEnabled: true,
      deliveryEnabled: true,
    });
  });
});

describe("the two switches are independent", () => {
  it("pausing delivery leaves generation alone", async () => {
    const { input } = await fixture();
    await setSwitches({ deliveryEnabled: false });

    // Generation is a different commitment and a different switch. Conflating
    // them would mean pausing playback to investigate a cost stopped the work
    // that was already paid for from finishing.
    expect((await admitGeneration(input)).ok).toBe(true);
    expect((await reportControls()).deliveryEnabled).toBe(false);
  });
});
