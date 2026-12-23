import type { DocumentSummary } from "@readalong/shared/contracts";
import { searchKey, titleSortKey } from "@readalong/shared/library";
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
      // `deleting: false` only. A version already mid-release has had its bytes
      // counted once; counting them again here would report freed quota twice
      // over. Inert until M09 sets the flag, and wrong from the moment it does.
      versions: { where: { deleting: false }, select: { sizeBytes: true } },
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
 * Remove one recording, in the two phases its callers already speak.
 *
 * §4 wants the quota released only once removal is **confirmed**, and the
 * clients implement exactly that: `document-detail.tsx` and `usage-view.tsx`
 * each issue a DELETE to mark, then a second with `?confirm=true`. The first
 * version of this function ignored the parameter and hard-deleted on the first
 * call — so the confirm answered 404, `apiDelete` threw, the document page
 * reported a failure for a delete that had fully succeeded, and "Free N bytes"
 * on the usage page removed one recording, threw, and abandoned the rest.
 *
 * It was written from §4 and the architecture doc without reading the callers.
 * The protocol was already there to be matched.
 *
 * There is no storage call between the phases before M09, and the phases are
 * still real: the mark sets a column the reader and the usage page both honour,
 * and the confirm is where the row goes.
 *
 * Jobs are deliberately NOT touched. They are the accounting record of what was
 * spent, and §4 keeps that after the asset is gone.
 */
export const deleteAudioVersion = async (input: {
  ownerId: string;
  versionId: string;
  confirm: boolean;
}): Promise<{
  state: "DELETING" | "REMOVED";
  releasedBytes: number;
} | null> => {
  const version = await prisma.audioVersion.findFirst({
    where: {
      id: input.versionId,
      document: { ownerId: input.ownerId, deletedAt: null },
    },
    select: { id: true, sizeBytes: true, deleting: true },
  });
  if (version === null) return null;

  if (!input.confirm) {
    // Already marked and asked again without confirming: a retry of the
    // removal, not a re-mark. Without this a version whose confirm never landed
    // — a rejected request, a closed tab, a reload between the two calls — is
    // stranded: unplayable, undeletable, and still counted in storage.
    if (version.deleting) {
      return { state: "DELETING", releasedBytes: 0 };
    }

    await prisma.audioVersion.update({
      where: { id: version.id },
      data: { deleting: true },
    });
    // Nothing released yet. Reporting the bytes here is how a quota shows space
    // freed that storage may still be holding.
    return { state: "DELETING", releasedBytes: 0 };
  }

  // `deleteMany`, not `delete`: the lookup above is a read on a non-unique
  // predicate, so two concurrent confirms both pass it and `delete` throws
  // P2025 at the loser — a Next 500 and an `ApiContractError` in the browser
  // instead of the NOT_FOUND this function promises. The same reason
  // `updateDocument` uses `updateMany`.
  const { count } = await prisma.audioVersion.deleteMany({
    where: {
      id: version.id,
      document: { ownerId: input.ownerId, deletedAt: null },
    },
  });
  if (count === 0) return null;

  return { state: "REMOVED", releasedBytes: version.sizeBytes };
};
