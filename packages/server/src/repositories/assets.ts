import type { AssetType } from "@readalong/shared/domain";
import { prisma } from "../database/index.ts";

/**
 * Finding the bytes behind a recording, owner-scoped like every other read.
 *
 * Separate from the reader bundle because the two answer different questions:
 * the bundle says what a recording *is*, this says where one file lives. A
 * caller holding a URL has already been told the recording exists; it still has
 * to be told, again, that this file is theirs — the id in the URL is not
 * authorization, and a URL is the most forwardable thing in the product.
 */

export type ServableAsset = {
  readonly storageKey: string;
  /** What the row remembers. The file on disk is what actually gets served. */
  readonly sizeBytes: number;
};

/**
 * One READY asset of a recording this owner holds, or `null`.
 *
 * `state: "READY"` is part of the filter rather than checked afterwards: §4 keeps
 * a version listed and unusable while its removal is in flight, and serving the
 * bytes of a file that is on its way out is exactly the "usable" half that rule
 * denies. A deleted document's recordings are likewise out of reach, because the
 * document filter carries `deletedAt: null`.
 *
 * `filename` is matched too. The URL carries the stored name — it is where the
 * container format is recorded — so a request for `audio.mp3` against a key
 * holding `audio.m4a` is answered NOT_FOUND rather than served under a name that
 * will not open.
 */
export const findServableAsset = async (input: {
  ownerId: string;
  audioVersionId: string;
  type: AssetType;
  filename: string;
}): Promise<ServableAsset | null> => {
  const asset = await prisma.asset.findFirst({
    where: {
      audioVersionId: input.audioVersionId,
      type: input.type,
      state: "READY",
      audioVersion: {
        deleting: false,
        document: { ownerId: input.ownerId, deletedAt: null },
      },
    },
    select: { storageKey: true, sizeBytes: true },
  });

  if (asset === null) return null;
  return asset.storageKey.endsWith(`/${input.filename}`) ? asset : null;
};
