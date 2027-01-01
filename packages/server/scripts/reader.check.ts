import { admitDraft } from "@readalong/shared/text";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { readReaderBundle } from "../src/repositories/documents.ts";
import { createDocument } from "../src/repositories/writes.ts";

/**
 * The reader bundle, which had no coverage at all.
 *
 * Two bugs a test here catches and nothing else did: dropping the owner filter
 * serves a stranger's snapshot text, and inverting the compatibility comparison
 * labels a stale recording `CURRENT` — the exact D011 failure the function's own
 * comment argues against, and the one that teaches a reader the highlighting is
 * broken.
 */

const OWNER = "user_check_reader_check";

afterAll(async () => {
  await prisma.user.deleteMany({
    where: { clerkUserId: { in: [OWNER, `${OWNER}_stranger`] } },
  });
  await prisma.$disconnect();
});

const fixture = async (sameText: boolean) => {
  const owner = await prisma.user.upsert({
    where: { clerkUserId: OWNER },
    update: { allowlisted: true },
    create: { clerkUserId: OWNER, allowlisted: true },
  });

  const admitted = await admitDraft("Reader", "The words as recorded.");
  if (!admitted.ok) throw new Error("fixture refused");
  const document = await createDocument({
    ownerId: owner.id,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });

  // The snapshot either matches the document's current hash or does not; that
  // comparison is the whole of `compatibility`.
  const snapshot = await prisma.contentSnapshot.create({
    data: {
      documentId: document.id,
      text: sameText ? admitted.canonicalText : "What it actually said.",
      hash: sameText ? admitted.hash : "e".repeat(64),
      normalizationVersion: admitted.normalizationVersion,
      codePointCount: admitted.codePointCount,
      byteCount: admitted.utf8ByteCount,
    },
  });
  const version = await prisma.audioVersion.create({
    data: {
      documentId: document.id,
      snapshotId: snapshot.id,
      capability: "FULL",
      voiceId: "Joanna",
      languageCode: "en-US",
      sizeBytes: 100,
    },
  });

  return { ownerId: owner.id, documentId: document.id, versionId: version.id };
};

describe("readReaderBundle", () => {
  it("serves the recording's own text, and says it is exact", async () => {
    const { ownerId, versionId, documentId } = await fixture(true);
    try {
      const bundle = await readReaderBundle(ownerId, versionId);
      expect(bundle?.snapshotText).toBe("The words as recorded.");
      // True because the real backend stores snapshots — the contract's comment
      // says "false for everything but the committed fixture", which was phase 1.
      expect(bundle?.snapshotIsExact).toBe(true);
      expect(bundle?.version.compatibility).toBe("CURRENT");
      // This fixture's version has no assets — nothing ran a worker for it — and
      // the reason says so rather than the URLs simply being empty. A version
      // WITH assets is covered in `apps/web`'s asset check, where the bytes are.
      // A storage key, not a URL: this layer does not sign, so it cannot return
      // one. The route turns these into URLs — this route's own signed path on
      // disk, a presigned S3 GET in a bucket. See `UnsignedReaderBundle`.
      expect(bundle?.audioKey).toBeNull();
      expect(bundle?.unavailable).toBe("ASSETS_PENDING");
      // True for everything this backend produces: the local provider is macOS
      // `say`, not Polly. It stops being a constant at M10, when the engine
      // becomes something the version records rather than something the reader
      // infers from which milestone it is.
      expect(bundle?.synthetic).toBe(true);
    } finally {
      await prisma.document.deleteMany({ where: { id: documentId } });
    }
  });

  it("calls a recording of older text OUTDATED", async () => {
    // Inverting the comparison labels a stale recording CURRENT, and the reader
    // then shows the document's current words beside audio that says something
    // else.
    const { ownerId, versionId, documentId } = await fixture(false);
    try {
      const bundle = await readReaderBundle(ownerId, versionId);
      expect(bundle?.version.compatibility).toBe("OUTDATED");
      // And still serves what the recording actually says, not the current text.
      expect(bundle?.snapshotText).toBe("What it actually said.");
    } finally {
      await prisma.document.deleteMany({ where: { id: documentId } });
    }
  });

  it("shows one owner nothing of another's", async () => {
    const { versionId, documentId } = await fixture(true);
    const stranger = await prisma.user.upsert({
      where: { clerkUserId: `${OWNER}_stranger` },
      update: { allowlisted: true },
      create: { clerkUserId: `${OWNER}_stranger`, allowlisted: true },
    });
    try {
      expect(await readReaderBundle(stranger.id, versionId)).toBeNull();
    } finally {
      await prisma.document.deleteMany({ where: { id: documentId } });
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  });
});
