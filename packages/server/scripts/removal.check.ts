import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { removeAudioVersion, removeDocument } from "../src/assets/removal.ts";
import { prisma } from "../src/database/index.ts";
import { createDocument } from "../src/repositories/writes.ts";
import type { AssetStore } from "../src/storage/store.ts";

/**
 * Deletion: the bytes, then the rows, and what happens when the bytes will not
 * go.
 *
 * Before this slice the two-phase delete moved rows and touched no files, so
 * every recording the worker produced was permanent while the quota reported its
 * space as freed. That is the direction §4 cares about least and S3 bills for
 * most.
 *
 * The store is a fake here on purpose. The filesystem one has its own tests; what
 * these cases need is to see *which keys were asked for and in what order*, and
 * to make a removal fail on demand — neither of which a real directory offers.
 */

const OWNER = "user_mock_removal_check";
const STRANGER = `${OWNER}_stranger`;

let ownerId = "";

type RecordingStore = AssetStore & {
  readonly removed: string[];
  failOn: string | null;
};

const recordingStore = (): RecordingStore => {
  const removed: string[] = [];
  return {
    removed,
    failOn: null,
    async remove(key) {
      if (this.failOn === key) throw new Error("storage refused");
      removed.push(key);
    },
    async put(_key, bytes) {
      return { sizeBytes: bytes.byteLength, checksum: "sha-fake" };
    },
    async read() {
      return new Uint8Array();
    },
    async size() {
      return null;
    },
    async openRange() {
      throw new Error("not served here");
    },
  };
};

/** A document with one recording of two assets, which is the normal shape. */
const fixture = async (options: { deleting?: boolean } = {}) => {
  const admitted = await admitDraft("Removal", "Words to be removed.");
  if (!admitted.ok) throw new Error("fixture refused");
  const document = await createDocument({
    ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });
  const snapshot = await prisma.contentSnapshot.create({
    data: {
      documentId: document.id,
      text: admitted.canonicalText,
      hash: admitted.hash,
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
      sizeBytes: 300,
      deleting: options.deleting ?? false,
      assets: {
        create: [
          {
            type: "AUDIO",
            storageKey: `owners/${ownerId}/jobs/${document.id}/audio.m4a`,
            sizeBytes: 200,
            state: options.deleting === true ? "DELETING" : "READY",
          },
          {
            type: "MARKS",
            storageKey: `owners/${ownerId}/jobs/${document.id}/marks.jsonl`,
            sizeBytes: 100,
            state: options.deleting === true ? "DELETING" : "READY",
          },
        ],
      },
    },
    include: { assets: true },
  });

  return { documentId: document.id, version };
};

beforeEach(async () => {
  // Both identities, in the hook rather than at the end of the test that makes
  // the stranger. A cleanup written as the last statement of a test body does
  // not run when the test fails earlier — so one failure left the row behind and
  // every later run collided on `users_mock_identity_key`, reporting a unique
  // constraint error where the real failure had been something else entirely.
  await prisma.user.deleteMany({
    where: { mockIdentity: { in: [OWNER, STRANGER] } },
  });
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  ownerId = owner.id;
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: { mockIdentity: { in: [OWNER, STRANGER] } },
  });
  await prisma.$disconnect();
});

describe("removeAudioVersion", () => {
  it("marks without touching storage, and reports nothing released", async () => {
    const { version } = await fixture();
    const store = recordingStore();

    const outcome = await removeAudioVersion(
      { ownerId, versionId: version.id, confirm: false },
      store,
    );

    expect(outcome).toEqual({ state: "DELETING", releasedBytes: 0 });
    // Nothing deleted: §4 releases the quota only once removal is confirmed,
    // and a mark that deleted bytes would make the confirm a formality.
    expect(store.removed).toEqual([]);

    const row = await prisma.audioVersion.findUniqueOrThrow({
      where: { id: version.id },
      include: { assets: true },
    });
    expect(row.deleting).toBe(true);
    // Both halves marked. The version's flag is what the reader and usage page
    // honour; the asset state is what the serving route filters on.
    expect(row.assets.map((asset) => asset.state)).toEqual([
      "DELETING",
      "DELETING",
    ]);
  });

  it("deletes every file, then the rows, and reports the bytes", async () => {
    const { version } = await fixture();
    const store = recordingStore();

    const outcome = await removeAudioVersion(
      { ownerId, versionId: version.id, confirm: true },
      store,
    );

    expect(outcome).toEqual({ state: "REMOVED", releasedBytes: 300 });
    expect(store.removed.sort()).toEqual(
      version.assets.map((asset) => asset.storageKey).sort(),
    );
    expect(
      await prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).toBeNull();
    // The asset rows cascade with the version rather than being left behind
    // pointing at files that are gone.
    expect(
      await prisma.asset.count({ where: { audioVersionId: version.id } }),
    ).toBe(0);
  });

  it("keeps the rows when storage refuses, so a retry can finish", async () => {
    // The asymmetry the whole order exists for. Rows first would leave a file
    // nothing points at — permanent, invisible, and billed monthly once this is
    // S3. Bytes first leaves a row marked DELETING whose next confirm succeeds.
    const { version } = await fixture();
    const store = recordingStore();
    store.failOn = version.assets[1]?.storageKey ?? null;

    await expect(
      removeAudioVersion(
        { ownerId, versionId: version.id, confirm: true },
        store,
      ),
    ).rejects.toThrow(/storage refused/);

    // Still there, and still findable, which is what makes the retry possible.
    expect(
      await prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).not.toBeNull();

    // And the retry finishes: removing the first key again is a no-op the store
    // tolerates, per §4's idempotent delete.
    store.failOn = null;
    const outcome = await removeAudioVersion(
      { ownerId, versionId: version.id, confirm: true },
      store,
    );
    expect(outcome).toEqual({ state: "REMOVED", releasedBytes: 300 });
    expect(
      await prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).toBeNull();
  });

  it("refuses another owner's recording and touches none of its files", async () => {
    const { version } = await fixture();
    const store = recordingStore();
    const stranger = await prisma.user.create({
      data: { mockIdentity: STRANGER, allowlisted: true },
    });

    const outcome = await removeAudioVersion(
      { ownerId: stranger.id, versionId: version.id, confirm: true },
      store,
    );

    expect(outcome).toBeNull();
    expect(
      await prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).not.toBeNull();
    /**
     * And nothing was deleted from storage.
     *
     * The row surviving is not enough. The confirm reads keys, deletes bytes,
     * *then* removes rows — so an owner filter missing from the key read alone
     * would delete somebody else's recording and still answer NOT_FOUND, with
     * the row left pointing at files that are gone. Only this assertion sees
     * that, and the first version of this case did not make it.
     */
    expect(store.removed).toEqual([]);
  });
});

describe("removeDocument", () => {
  it("deletes the files under it before the document goes", async () => {
    const { documentId, version } = await fixture();
    const store = recordingStore();

    const outcome = await removeDocument({ ownerId, documentId }, store);

    expect(outcome).toEqual({ releasedBytes: 300 });
    expect(store.removed.sort()).toEqual(
      version.assets.map((asset) => asset.storageKey).sort(),
    );

    // Soft-deleted, because §4 keeps the accounting and the text after the
    // asset is gone.
    const row = await prisma.document.findUniqueOrThrow({
      where: { id: documentId },
      select: { deletedAt: true },
    });
    expect(row.deletedAt).not.toBeNull();
  });

  it("counts a recording that was already marked for deletion", async () => {
    // The bug this slice found. The filter was `deleting: false`, on the
    // reasoning that a mid-release version's bytes "had been counted once" —
    // they had not. Marking reports zero and leaves the version in the quota
    // sum, so leaving it out here under-reported what the delete frees.
    const { documentId } = await fixture({ deleting: true });

    const outcome = await removeDocument(
      { ownerId, documentId },
      recordingStore(),
    );

    expect(outcome).toEqual({ releasedBytes: 300 });
  });
});
