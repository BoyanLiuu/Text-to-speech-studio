import type { DocumentSummary } from "@readalong/shared/contracts";
import { searchKey, titleSortKey } from "@readalong/shared/library";
import { Prisma } from "../generated/prisma/client.ts";
import { prisma } from "../database/index.ts";

/**
 * Creating, renaming and removing a document.
 *
 * Everything here writes, and three rules hold across all of it.
 *
 * **The keys travel with the title.** `search_key` and `title_sort_key` are
 * derived data that nothing recomputes — no trigger, no generated column — so a
 * title written without them leaves a document findable under its old name and
 * sorted in its old place. They are set in the same statement as the title, by
 * the same `packages/shared` functions the browser uses, and `titleWrite` below
 * is the only way any of the three gets written.
 *
 * **The hash is the server's.** FEATURE_ARCHITECTURE §2 recomputes it rather
 * than trusting a client-supplied value; the caller passes canonical text and
 * the hash is taken from that, never from the request body.
 *
 * **No snapshot is created here.** A snapshot is the text a *recording* was
 * made from, so it is materialised when a generation binds to it, not when a
 * document is saved. A snapshot with no version would be a row that claims a
 * recording exists.
 */

/**
 * The title and both keys derived from it, as one object.
 *
 * A function rather than three fields spelled out at each call site, because
 * "remember to write the keys too" is the kind of rule that holds until the
 * second caller. There is no path to setting a title that does not go through
 * here.
 */
const titleWrite = (title: string) => ({
  title,
  searchKey: searchKey(title),
  titleSortKey: titleSortKey(title),
});

/** Everything `DocumentSummary` needs for a document that has no recordings. */
const newSummary = (document: {
  id: string;
  title: string;
  codePointCount: number;
  favorite: boolean;
  createdAt: Date;
  updatedAt: Date;
}): DocumentSummary => ({
  id: document.id,
  title: document.title,
  codePointCount: document.codePointCount,
  // Honest rather than empty-by-omission: a document created a moment ago has
  // no recordings, so there are no languages, no count and no latest version.
  // This is why `POST /documents` can answer its own contract where
  // `GET /documents/:id` cannot — that one needs jobs, which have no table yet.
  languageCodes: [],
  audioVersionCount: 0,
  latestVersion: null,
  favorite: document.favorite,
  createdAt: document.createdAt.toISOString(),
  updatedAt: document.updatedAt.toISOString(),
});

export const createDocument = async (input: {
  ownerId: string;
  title: string;
  /** Already normalized and validated by the caller. */
  canonicalText: string;
  /** Computed from `canonicalText` by the server, never taken from the body. */
  hash: string;
  codePointCount: number;
}): Promise<DocumentSummary> => {
  const document = await prisma.document.create({
    data: {
      ownerId: input.ownerId,
      ...titleWrite(input.title),
      currentText: input.canonicalText,
      currentTextHash: input.hash,
      codePointCount: input.codePointCount,
    },
  });

  return newSummary(document);
};

/**
 * Rename, favourite, or both.
 *
 * Returns whether anything was written: `false` when the document is not this
 * owner's, so the route answers NOT_FOUND. It used to re-read the row and return
 * the new values, which was a second round trip with no `deletedAt` filter and
 * no catch — a hard delete landing between the two statements turned a
 * deliberate NOT_FOUND into a 500. The route needs the full summary anyway and
 * fetches it itself. Not 403: telling a caller "that exists but is not yours" confirms
 * the id, and an id is the only thing they would need to ask again about
 * somebody else's document.
 */
export const updateDocument = async (input: {
  ownerId: string;
  documentId: string;
  title?: string;
  favorite?: boolean;
  /**
   * New text, already normalized and validated, with its server-computed hash
   * and count. All three or none — a hash written without its text, or a text
   * written without its count, is a document that disagrees with itself, and
   * `compatibility` is derived from exactly that hash.
   */
  text?: { canonicalText: string; hash: string; codePointCount: number };
}): Promise<boolean> => {
  // `updateMany` rather than `update`: it takes a full `where`, so the owner
  // filter is part of the write instead of a check performed before it. `update`
  // accepts only a unique field, which would mean reading the row, comparing the
  // owner in application code, and writing — three steps where another request
  // can land in between.
  const { count } = await prisma.document.updateMany({
    where: { id: input.documentId, ownerId: input.ownerId, deletedAt: null },
    data: {
      ...(input.title === undefined ? {} : titleWrite(input.title)),
      ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
      ...(input.text === undefined
        ? {}
        : {
            currentText: input.text.canonicalText,
            currentTextHash: input.text.hash,
            codePointCount: input.text.codePointCount,
          }),
    },
  });
  return count > 0;
};

/**
 * Remove a document, keeping what was spent on it.
 *
 * Soft deletion. §7 asks for a deletion status rather than a vanishing row
 * because accounting has to outlive the thing it accounts for — the jobs that
 * paid for a recording stay, and §4 is explicit that storage is released only
 * once a delete is *verified*.
 *
 * `REMOVED` is honest today and will not be once there are real files. There
 * are no S3 objects before M09, so nothing can be half-deleted and the
 * transition completes immediately; from M09 a version with assets becomes
 * `DELETING` until the storage delete is confirmed, which is what the
 * `deleting` column on `audio_versions` exists for.
 */
export const deleteDocument = async (input: {
  ownerId: string;
  documentId: string;
}): Promise<{ releasedBytes: number } | null> => {
  const document = await prisma.document.findFirst({
    where: { id: input.documentId, ownerId: input.ownerId, deletedAt: null },
    select: {
      id: true,
      /**
       * EVERY version, including ones already marked `deleting`.
       *
       * The filter used to be `deleting: false`, on the reasoning that a version
       * mid-release "has had its bytes counted once". It has not: marking
       * reports `releasedBytes: 0` and leaves the version in the quota sum —
       * `readUsageSummary` counts every version that still exists, deliberately,
       * because §4 releases the quota only once removal is confirmed. So a
       * marked version's bytes have never been reported released, and leaving
       * them out here under-reported what deleting the document frees.
       */
      versions: { select: { id: true, sizeBytes: true } },
    },
  });
  if (document === null) return null;

  const releasedBytes = document.versions.reduce(
    (total, version) => total + version.sizeBytes,
    0,
  );

  await prisma.document.update({
    where: { id: document.id },
    data: { deletedAt: new Date() },
  });

  return { releasedBytes };
};

/**
 * The keys of every file under a document, for the caller about to delete them.
 *
 * Read before the document is soft-deleted, because `readVersionAssetKeys` and
 * every other owner-scoped read filter on `deletedAt: null` — afterwards nothing
 * can find them, and the bytes become orphans charged to a quota with no row to
 * release them.
 */
export const readDocumentAssetKeys = (input: {
  ownerId: string;
  documentId: string;
}): Promise<string[]> =>
  readAssetKeys({
    audioVersion: {
      document: {
        id: input.documentId,
        ownerId: input.ownerId,
        deletedAt: null,
      },
    },
  });

/**
 * Phase one of removing a recording: say it is going, delete nothing.
 *
 * The protocol as a whole lives on `removeAudioVersion` in `assets/removal.ts`,
 * which is what owns the order; this is only the mark. Saying so because this
 * docblock used to describe both phases while sitting on a function that
 * performs one.
 *
 * Marking is not a formality. The version's `deleting` flag is what the reader
 * and the usage page honour, and the assets' state is what the serving route
 * filters on — together they are §4's "listed and unusable until removal is
 * confirmed". Nothing is released here, because nothing is gone.
 *
 * Jobs are deliberately NOT touched, here or in the confirm. They are the
 * accounting record of what was spent, and §4 keeps that after the asset is gone.
 *
 * Returns `null` when there is no such recording for this owner, so the caller
 * can answer NOT_FOUND without a second read.
 */
export const markAudioVersionDeleting = async (input: {
  ownerId: string;
  versionId: string;
}): Promise<boolean> => {
  const version = await prisma.audioVersion.findFirst({
    where: {
      id: input.versionId,
      document: { ownerId: input.ownerId, deletedAt: null },
    },
    select: { id: true, deleting: true },
  });
  if (version === null) return false;

  // Already marked and asked again: a retry of the removal, not a re-mark, and
  // not an error. Without tolerating it a version whose confirm never landed —
  // a rejected request, a closed tab, a reload between the two calls — is
  // stranded: unplayable, undeletable, and still counted in storage.
  //
  // Whether this call did the marking or found it done is not reported, because
  // no caller can act on the difference: the answer is DELETING either way.
  if (version.deleting) return true;

  // Both halves, in one transaction. Marking only one leaves the other saying
  // this recording is fine.
  await prisma.$transaction([
    prisma.audioVersion.update({
      where: { id: version.id },
      data: { deleting: true },
    }),
    prisma.asset.updateMany({
      where: { audioVersionId: version.id },
      data: { state: "DELETING" },
    }),
  ]);

  return true;
};

/**
 * Asset keys for whatever `where` selects.
 *
 * Private, with both public readers below supplying their own owner filter. One
 * query because the two differ only in how they reach the owner, and two copies
 * of "which bytes belong to this person" is one of them being wrong later.
 */
const readAssetKeys = async (
  where: Prisma.AssetWhereInput,
): Promise<string[]> => {
  const assets = await prisma.asset.findMany({
    where,
    select: { storageKey: true },
  });
  return assets.map((asset) => asset.storageKey);
};

/**
 * The keys of a recording's files, for the caller that is about to delete them.
 *
 * Read before the rows go, because once the rows are gone nothing knows where
 * the bytes were — which is how an orphan becomes permanent.
 */
export const readVersionAssetKeys = (input: {
  ownerId: string;
  versionId: string;
}): Promise<string[]> =>
  readAssetKeys({
    audioVersionId: input.versionId,
    audioVersion: { document: { ownerId: input.ownerId, deletedAt: null } },
  });

/**
 * Remove the rows, once the bytes are gone.
 *
 * Called only after storage has confirmed the delete, which is the whole of §4's
 * "perform idempotent S3 delete, confirm then release quota and mark removed".
 * The quota is summed from these rows, so removing them IS the release — and
 * doing it before the bytes are gone is the product claiming space it has not
 * freed.
 */
export const purgeAudioVersion = async (input: {
  ownerId: string;
  versionId: string;
}): Promise<{ releasedBytes: number } | null> => {
  const version = await prisma.audioVersion.findFirst({
    where: {
      id: input.versionId,
      document: { ownerId: input.ownerId, deletedAt: null },
    },
    select: { id: true, sizeBytes: true },
  });
  if (version === null) return null;

  // `deleteMany`, not `delete`: the lookup above is a read on a non-unique
  // predicate, so two concurrent confirms both pass it and `delete` throws
  // P2025 at the loser — a Next 500 and an `ApiContractError` in the browser
  // instead of the NOT_FOUND this function promises. The same reason
  // `updateDocument` uses `updateMany`. The assets cascade.
  const { count } = await prisma.audioVersion.deleteMany({
    where: {
      id: version.id,
      document: { ownerId: input.ownerId, deletedAt: null },
    },
  });
  if (count === 0) return null;

  return { releasedBytes: version.sizeBytes };
};
