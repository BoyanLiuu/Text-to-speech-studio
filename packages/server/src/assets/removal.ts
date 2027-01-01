import {
  deleteDocument,
  markAudioVersionDeleting,
  purgeAudioVersion,
  readDocumentAssetKeys,
  readVersionAssetKeys,
} from "../repositories/writes.ts";
import { assetStore } from "../storage/resolve.ts";
import type { AssetStore } from "../storage/store.ts";

/**
 * Removing a recording: the bytes, then the rows.
 *
 * ### Why this is not in `repositories/`
 *
 * That barrel's first line is "the only code that talks to Prisma", and this
 * talks to storage as well. It is also why it could not simply be added there:
 * `storage/env.ts` validates `ASSET_ROOT` at import and throws without it, so a
 * repository that imported the store would make every route in the app — the
 * library, the editor, the session — refuse to start without a variable only
 * two of them need. The worker is split the same way and for the same reason.
 *
 * ### The order, which is the whole design
 *
 * §4: "mark DELETING, perform idempotent S3 delete, confirm then release quota
 * and mark removed". Bytes first, rows second, and the two failure windows are
 * not symmetric:
 *
 *  - **rows first** leaves a file with nothing pointing at it. Nothing knows the
 *    key any more, so the bytes are charged to a quota that can never release
 *    them — permanent, invisible, and billed monthly once this is S3.
 *  - **bytes first** leaves a row marked DELETING whose file is already gone.
 *    The next confirm deletes nothing (the store's remove is idempotent) and
 *    removes the row. Self-healing, which is why the retry path exists at all.
 *
 * The quota is summed from the version rows, so removing them *is* the release.
 * Reporting released bytes before the files are gone is the product claiming
 * space it has not freed — the mistake §4 names and this project has made twice.
 *
 * ### The protocol the clients already speak
 *
 * §4 wants the quota released only once removal is **confirmed**, and both call
 * sites implement exactly that: `document-detail.tsx` and `usage-view.tsx` each
 * issue a DELETE to mark, then a second with `?confirm=true`. An earlier version
 * of this ignored the parameter and hard-deleted on the first call — so the
 * confirm answered 404, `apiDelete` threw, the document page reported a failure
 * for a delete that had fully succeeded, and "Free N bytes" on the usage page
 * removed one recording, threw, and abandoned the rest. It had been written from
 * §4 and the architecture doc without reading the callers; the protocol was
 * already there to be matched.
 */

export type RemovalOutcome = {
  readonly state: "DELETING" | "REMOVED";
  readonly releasedBytes: number;
};

export const removeAudioVersion = async (
  input: {
    ownerId: string;
    versionId: string;
    confirm: boolean;
  },
  store: AssetStore = assetStore(),
): Promise<RemovalOutcome | null> => {
  if (!input.confirm) {
    const found = await markAudioVersionDeleting(input);
    if (!found) return null;
    // Nothing released yet, whether this marked it or found it marked.
    // Reporting the bytes here is how a quota shows space freed that storage is
    // still holding.
    return { state: "DELETING", releasedBytes: 0 };
  }

  // Read the keys before anything is removed: once the rows are gone nothing
  // knows where the bytes were.
  const keys = await readVersionAssetKeys(input);

  // Sequential rather than `Promise.all`: a failure part-way through must leave
  // the rows intact so the next confirm retries, and a parallel version would
  // have to decide what a mixture of outcomes means. There are at most two.
  for (const key of keys) {
    await store.remove(key);
  }

  const purged = await purgeAudioVersion(input);
  if (purged === null) return null;

  return { state: "REMOVED", releasedBytes: purged.releasedBytes };
};

/**
 * Remove a document, and the bytes of every recording under it.
 *
 * §4: "Delete document only after coordinated asset handling." The coordination
 * is the same order as above, for the same reason — the document's soft delete
 * is what takes its recordings out of the quota, so the files must be gone
 * before it lands or the figure claims space that is still occupied.
 *
 * And the keys have to be read first for a sharper reason than the single-
 * version case: every owner-scoped read filters on `deletedAt: null`, so once
 * the document is soft-deleted nothing can find its assets at all. The bytes
 * would be orphaned beyond reach, not merely untidy.
 *
 * There is no mark phase. A document delete is one call from the client and §4
 * asks for two phases of the *asset*, which the recordings underneath already
 * had their chance at; adding a second round trip here would be a protocol the
 * UI does not speak.
 */
export const removeDocument = async (
  input: { ownerId: string; documentId: string },
  store: AssetStore = assetStore(),
): Promise<{ releasedBytes: number } | null> => {
  const keys = await readDocumentAssetKeys(input);

  for (const key of keys) {
    await store.remove(key);
  }

  return deleteDocument(input);
};
