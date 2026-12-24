import type { AssetType } from "@readalong/shared/domain";

/**
 * Where a recording's files live, as a key.
 *
 * Scoped by owner first so that a prefix is a person — which is what makes an
 * owner-scoped bucket policy expressible at M09, and what makes "delete
 * everything belonging to this account" a prefix operation rather than a query.
 *
 * ### Why the job, and not the version
 *
 * §4 wants permanent keys "scoped by owner/version and type", with incoming ones
 * "by job/stage/attempt". That split exists because Polly's asynchronous task
 * writes to storage on its own, before anything has validated it, so the bytes
 * need somewhere to land that is not yet the recording's address;
 * reconciliation then copies incoming to permanent.
 *
 * There is no such path here. The local provider hands the worker its bytes, so
 * there is nothing to promote — and the version id the permanent key wants does
 * not exist when the key is needed, because the first stage to succeed is what
 * creates the version. Keying by job is unique and stable for the same reason
 * one job produces at most one recording, and a retry of a stage writes the same
 * key again, which `put` overwrites.
 *
 * M09 adds the promotion, and these keys become the incoming half of it.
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
  jobId: string;
  type: AssetType;
  extension: string;
}): string =>
  `owners/${input.ownerId}/jobs/${input.jobId}/${
    input.type === "AUDIO" ? "audio" : "marks"
  }.${input.extension}`;
