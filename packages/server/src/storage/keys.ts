import type { AssetType } from "@readalong/shared/domain";

/**
 * Where a recording's files live, as a key.
 *
 * §4: "Permanent S3 keys scoped by owner/version and type". Scoped by owner
 * first so that a prefix is a person — which is what makes an owner-scoped
 * bucket policy expressible at M09, and what makes "delete everything belonging
 * to this account" a prefix operation rather than a query.
 *
 * The extension carries the real container format, because the type does not:
 * the local provider emits AAC and only M10's Polly makes "mp3" true. The reader
 * already resolves format from the path for exactly this reason.
 *
 * Both ids are UUIDs from the database, never anything a caller supplied, so
 * this cannot be made to escape its root — but `assetPath` checks anyway,
 * because "the input is always a UUID" is an invariant held somewhere else.
 */
export const assetKey = (input: {
  ownerId: string;
  audioVersionId: string;
  type: AssetType;
  extension: string;
}): string =>
  `owners/${input.ownerId}/versions/${input.audioVersionId}/${
    input.type === "AUDIO" ? "audio" : "marks"
  }.${input.extension}`;
