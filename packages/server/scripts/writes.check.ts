import { searchKey, titleSortKey } from "@readalong/shared/library";
import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { removeAudioVersion, removeDocument } from "../src/assets/removal.ts";
import { createDocument, updateDocument } from "../src/repositories/writes.ts";
import {
  findDocumentSummary,
  queryLibrary,
} from "../src/repositories/documents.ts";

/**
 * The write routes' repository: creating, renaming and removing a document.
 *
 * The assertions that matter here are about things nothing else can catch:
 *
 *  - The derived keys travel with the title. `search_key` and `title_sort_key`
 *    have no trigger and no generated column, so a write that forgets them
 *    leaves a document findable under its old name — and the only way to see
 *    that is to rename a document and then search for it.
 *  - Ownership is enforced by the write, not by a check before it. Proven by
 *    denial: a stranger renaming or deleting must change nothing.
 *  - Deletion keeps the accounting. §4 releases storage only once a delete is
 *    verified, and the jobs that paid for a recording outlive it.
 */

const OWNER = "user_mock_writes_check";
const STRANGER = `${OWNER}_stranger`;

let ownerId = "";
let strangerId = "";

const draft = async (title: string, text: string) => {
  const admitted = await admitDraft(title, text);
  if (!admitted.ok)
    throw new Error(`fixture draft refused: ${admitted.message}`);
  return admitted;
};

beforeAll(async () => {
  const owner = await prisma.user.upsert({
    where: { mockIdentity: OWNER },
    update: { allowlisted: true },
    create: { mockIdentity: OWNER, allowlisted: true },
  });
  const stranger = await prisma.user.upsert({
    where: { mockIdentity: STRANGER },
    update: { allowlisted: true },
    create: { mockIdentity: STRANGER, allowlisted: true },
  });
  ownerId = owner.id;
  strangerId = stranger.id;
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: { mockIdentity: { in: [OWNER, STRANGER] } },
  });
  await prisma.$disconnect();
});

describe("createDocument", () => {
  it("stores the canonical text, the server's hash, and both keys", async () => {
    const admitted = await draft("  Le Café  ", "Un café, s'il vous plaît.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    const row = await prisma.document.findUniqueOrThrow({
      where: { id: created.id },
    });

    // The title as validation produced it, trimmed — not as it arrived.
    expect(row.title).toBe("Le Café");
    expect(row.currentTextHash).toBe(admitted.hash);
    expect(row.currentText).toBe(admitted.canonicalText);
    expect(row.searchKey).toBe(searchKey("Le Café"));
    expect(row.titleSortKey).toBe(titleSortKey("Le Café"));

    // A document created a moment ago honestly has no recordings, which is why
    // this route can answer its contract where `GET /documents/:id` cannot.
    expect(created.audioVersionCount).toBe(0);
    expect(created.latestVersion).toBeNull();
    expect(created.languageCodes).toEqual([]);

    await prisma.document.delete({ where: { id: created.id } });
  });

  it("creates no snapshot", async () => {
    // A snapshot is the text a *recording* was made from, so it is materialised
    // when a generation binds to it. One created at save time would be a row
    // claiming a recording exists.
    const admitted = await draft("No snapshot", "Some text.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    expect(
      await prisma.contentSnapshot.count({ where: { documentId: created.id } }),
    ).toBe(0);

    await prisma.document.delete({ where: { id: created.id } });
  });
});

describe("updateDocument", () => {
  const withDocument = async (
    title: string,
    body: (id: string) => Promise<void>,
  ) => {
    const admitted = await draft(title, "Body text for the rename tests.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });
    try {
      await body(created.id);
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  };

  it("rewrites both keys with the title, so a rename changes what finds it", async () => {
    await withDocument("Findable Before", async (id) => {
      await updateDocument({
        ownerId,
        documentId: id,
        title: "Findable After",
      });

      const row = await prisma.document.findUniqueOrThrow({ where: { id } });
      expect(row.searchKey).toBe(searchKey("Findable After"));
      expect(row.titleSortKey).toBe(titleSortKey("Findable After"));

      // The observable consequence, which is the point: the old name no longer
      // finds it and the new one does. A write that updated `title` alone passes
      // every assertion above except these two.
      const base = {
        q: undefined,
        language: undefined,
        status: undefined,
        favorite: undefined,
        sort: "updated" as const,
        direction: "desc" as const,
        offset: 0,
        limit: 50,
      };
      const forOld = await queryLibrary(ownerId, { ...base, q: "before" });
      const forNew = await queryLibrary(ownerId, { ...base, q: "after" });
      expect(forOld.items.map((item) => item.id)).not.toContain(id);
      expect(forNew.items.map((item) => item.id)).toContain(id);
    });
  });

  it("changes favourite without touching the title", async () => {
    await withDocument("Keep This Title", async (id) => {
      // `updateDocument` reports only whether it wrote; the route fetches the
      // summary separately, so the values are asserted from the row.
      expect(
        await updateDocument({ ownerId, documentId: id, favorite: true }),
      ).toBe(true);

      const row = await prisma.document.findUniqueOrThrow({ where: { id } });
      expect(row.favorite).toBe(true);
      expect(row.title).toBe("Keep This Title");
    });
  });

  it("refuses a stranger, and changes nothing", async () => {
    await withDocument("Not Yours", async (id) => {
      expect(
        await updateDocument({
          ownerId: strangerId,
          documentId: id,
          title: "Taken",
        }),
      ).toBe(false);

      const row = await prisma.document.findUniqueOrThrow({ where: { id } });
      expect(row.title).toBe("Not Yours");
    });
  });

  /**
   * D011, as the only assertion that can actually prove it.
   *
   * A recording's word timings are byte offsets into the exact text it was made
   * from, so an edit that mutated the snapshot would silently misalign every
   * highlight in it — the failure mode with no symptom. The database refuses
   * that with a trigger (`database.check.ts` proves the refusal); what this
   * proves is the other half: that the edit path does not even try, and that the
   * recording becomes *derived-outdated* instead.
   *
   * The hash comparison is the derivation. `compatibility` is not stored, so
   * "outdated" means exactly "snapshot hash ≠ current text hash" — which is why
   * the assertion is on the two hashes rather than on a column.
   */
  it("replaces the text and its hash, leaving the snapshot untouched", async () => {
    const before = await draft(
      "Edited Document",
      "The words it was made from.",
    );
    const created = await createDocument({
      ownerId,
      title: before.title,
      canonicalText: before.canonicalText,
      hash: before.hash,
      codePointCount: before.codePointCount,
    });

    try {
      const snapshot = await prisma.contentSnapshot.create({
        data: {
          documentId: created.id,
          text: before.canonicalText,
          hash: before.hash,
          normalizationVersion: before.normalizationVersion,
          codePointCount: before.codePointCount,
          byteCount: before.utf8ByteCount,
        },
      });
      const version = await prisma.audioVersion.create({
        data: {
          documentId: created.id,
          snapshotId: snapshot.id,
          capability: "FULL",
          voiceId: "Joanna",
          languageCode: "en-US",
          sizeBytes: 1_000,
        },
      });

      const after = await draft(
        "Edited Document",
        "Completely different words.",
      );
      expect(
        await updateDocument({
          ownerId,
          documentId: created.id,
          text: {
            canonicalText: after.canonicalText,
            hash: after.hash,
            codePointCount: after.codePointCount,
          },
        }),
      ).toBe(true);

      const row = await prisma.document.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(row.currentText).toBe(after.canonicalText);
      expect(row.currentTextHash).toBe(after.hash);
      // Written together or not at all: a count left at the old value is what
      // the library row and the editor's readout both display.
      expect(row.codePointCount).toBe(after.codePointCount);

      // The snapshot is byte-for-byte what it was, and the recording still
      // points at it.
      const keptSnapshot = await prisma.contentSnapshot.findUniqueOrThrow({
        where: { id: snapshot.id },
      });
      expect(keptSnapshot.text).toBe(before.canonicalText);
      expect(keptSnapshot.hash).toBe(before.hash);

      const keptVersion = await prisma.audioVersion.findUniqueOrThrow({
        where: { id: version.id },
      });
      expect(keptVersion.snapshotId).toBe(snapshot.id);

      // And the consequence a reader sees: the hashes now differ, which is the
      // whole of `compatibility: "OUTDATED"`.
      expect(keptSnapshot.hash).not.toBe(row.currentTextHash);

      // No second snapshot. An edit that materialised one would be claiming a
      // recording exists for text nothing has spoken.
      expect(
        await prisma.contentSnapshot.count({
          where: { documentId: created.id },
        }),
      ).toBe(1);
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  });
});

describe("removeAudioVersion", () => {
  it("removes one recording, releases its bytes, and keeps the rest", async () => {
    const admitted = await draft("Two Recordings", "Text with two takes.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    try {
      const snapshot = await prisma.contentSnapshot.create({
        data: {
          documentId: created.id,
          text: admitted.canonicalText,
          hash: admitted.hash,
          normalizationVersion: admitted.normalizationVersion,
          codePointCount: admitted.codePointCount,
          byteCount: admitted.utf8ByteCount,
        },
      });
      const jobsBefore = await prisma.generationJob.count({
        where: { ownerId },
      });
      const [first, second] = await Promise.all([
        prisma.audioVersion.create({
          data: {
            documentId: created.id,
            snapshotId: snapshot.id,
            capability: "FULL",
            voiceId: "Joanna",
            languageCode: "en-US",
            sizeBytes: 1_111,
          },
        }),
        prisma.audioVersion.create({
          data: {
            documentId: created.id,
            snapshotId: snapshot.id,
            capability: "FULL",
            voiceId: "Matthew",
            languageCode: "en-US",
            sizeBytes: 2_222,
          },
        }),
      ]);

      // Phase one marks and releases nothing — the quota is released only once
      // removal is confirmed (§4), and reporting bytes here is how a quota shows
      // space freed that storage may still hold.
      expect(
        await removeAudioVersion({
          ownerId,
          versionId: first.id,
          confirm: false,
        }),
      ).toEqual({ state: "DELETING", releasedBytes: 0 });
      expect(
        (
          await prisma.audioVersion.findUniqueOrThrow({
            where: { id: first.id },
          })
        ).deleting,
      ).toBe(true);

      // Asking again without confirming is a retry of the removal, not a
      // re-mark: a version whose confirm never landed would otherwise be
      // stranded — unplayable, undeletable, still counted in storage.
      expect(
        await removeAudioVersion({
          ownerId,
          versionId: first.id,
          confirm: false,
        }),
      ).toEqual({ state: "DELETING", releasedBytes: 0 });

      expect(
        await removeAudioVersion({
          ownerId,
          versionId: first.id,
          confirm: true,
        }),
      ).toEqual({ state: "REMOVED", releasedBytes: 1_111 });

      // One of two, not both. Deriving storage per document rather than per
      // recording is the bug that made this figure stay put when one of two
      // was deleted.
      const left = await prisma.audioVersion.findMany({
        where: { documentId: created.id },
        select: { id: true },
      });
      expect(left.map((row) => row.id)).toEqual([second.id]);

      // A second confirm releases nothing a second time.
      expect(
        await removeAudioVersion({
          ownerId,
          versionId: first.id,
          confirm: true,
        }),
      ).toBeNull();

      // And the jobs that paid for it survive — the claim the doc comment leans
      // hardest on. `GenerationJob.audioVersionId` is a bare `String?` today;
      // the moment somebody makes it a relation with `onDelete: Cascade`, this
      // is what notices.
      expect(await prisma.generationJob.count({ where: { ownerId } })).toBe(
        jobsBefore,
      );
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  });

  it("refuses a stranger, and removes nothing", async () => {
    const admitted = await draft("Not Yours Either", "Text with one take.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    try {
      const snapshot = await prisma.contentSnapshot.create({
        data: {
          documentId: created.id,
          text: admitted.canonicalText,
          hash: admitted.hash,
          normalizationVersion: admitted.normalizationVersion,
          codePointCount: admitted.codePointCount,
          byteCount: admitted.utf8ByteCount,
        },
      });
      const version = await prisma.audioVersion.create({
        data: {
          documentId: created.id,
          snapshotId: snapshot.id,
          capability: "FULL",
          voiceId: "Joanna",
          languageCode: "en-US",
          sizeBytes: 500,
        },
      });

      expect(
        await removeAudioVersion({
          ownerId: strangerId,
          versionId: version.id,
          confirm: false,
        }),
      ).toBeNull();
      expect(
        await prisma.audioVersion.count({ where: { id: version.id } }),
      ).toBe(1);
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  });
});

describe("findDocumentSummary", () => {
  it("answers the whole summary a client parses, or null for a stranger", async () => {
    // `PATCH` returns this, and `document-detail.tsx` parses it with the full
    // `documentSummarySchema`. An earlier version answered `{ title, favorite }`,
    // which fails `safeParse` on the missing `id` and timestamps — so the
    // favourite toggle reported a failure for a write that had committed.
    const admitted = await draft("Whole Summary", "Body for the summary test.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    try {
      const summary = await findDocumentSummary(ownerId, created.id);
      expect(summary).not.toBeNull();
      // Every field the schema demands, not a subset.
      expect(Object.keys(summary ?? {}).sort()).toEqual(
        [
          "audioVersionCount",
          "codePointCount",
          "createdAt",
          "favorite",
          "id",
          "languageCodes",
          "latestVersion",
          "title",
          "updatedAt",
        ].sort(),
      );

      // Owner-scoped, like every other read.
      expect(await findDocumentSummary(strangerId, created.id)).toBeNull();
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  });
});

describe("removeDocument", () => {
  it("soft-deletes, reports the bytes, and hides it from the library", async () => {
    const admitted = await draft("To Remove", "Text that will be removed.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    const snapshot = await prisma.contentSnapshot.create({
      data: {
        documentId: created.id,
        text: admitted.canonicalText,
        hash: admitted.hash,
        normalizationVersion: admitted.normalizationVersion,
        codePointCount: admitted.codePointCount,
        byteCount: admitted.utf8ByteCount,
      },
    });
    await prisma.audioVersion.create({
      data: {
        documentId: created.id,
        snapshotId: snapshot.id,
        capability: "FULL",
        voiceId: "Joanna",
        languageCode: "en-US",
        durationMs: 1000,
        sizeBytes: 4_242,
      },
    });

    const removed = await removeDocument({ ownerId, documentId: created.id });
    expect(removed).toEqual({ releasedBytes: 4_242 });

    // The row survives, carrying its accounting. §7 wants a deletion status
    // rather than a vanishing row, because what was spent outlives the asset.
    const row = await prisma.document.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.deletedAt).not.toBeNull();

    const library = await queryLibrary(ownerId, {
      q: undefined,
      language: undefined,
      status: undefined,
      favorite: undefined,
      sort: "updated",
      direction: "desc",
      offset: 0,
      limit: 50,
    });
    expect(library.items.map((item) => item.id)).not.toContain(created.id);
    expect(library.unfilteredTotal).toBe(0);

    await prisma.document.delete({ where: { id: created.id } });
  });

  it("refuses a stranger, and removes nothing", async () => {
    const admitted = await draft("Also Not Yours", "Still here afterwards.");
    const created = await createDocument({
      ownerId,
      title: admitted.title,
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    });

    try {
      expect(
        await removeDocument({ ownerId: strangerId, documentId: created.id }),
      ).toBeNull();
      const row = await prisma.document.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(row.deletedAt).toBeNull();
    } finally {
      await prisma.document.deleteMany({ where: { id: created.id } });
    }
  });
});
