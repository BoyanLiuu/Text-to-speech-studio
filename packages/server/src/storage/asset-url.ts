import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DELIVERY } from "@readalong/shared/limits";
import { storageBackend } from "./resolve.ts";
import { signAssetUrl } from "./signing.ts";

/**
 * The URL the reader is given for one asset.
 *
 * Two mechanisms, one question. On disk the product serves the bytes from its
 * own route and signs that URL with `ASSET_URL_SECRET`; on S3 the browser
 * fetches the object directly from a presigned URL and the route stops being
 * involved. The caller does not choose — configuration does.
 *
 * ### Why the reader cannot just be handed a path
 *
 * `<audio src>` cannot send a header, which is the defect this whole design
 * exists around: the asset route once authorised by the identity header, and
 * audio silently failed to play because a media element has no way to attach
 * one. A URL that carries its own authorisation is the only shape that works for
 * both `fetch` and a media element, and a presigned S3 URL is the same idea with
 * AWS doing the signing.
 *
 * ### Both are bearer credentials, and expire
 *
 * Fifteen minutes, `DELIVERY.signedUrlMaxSeconds`, for both — ARCHITECTURE §10
 * caps a presigned GET there, and the HMAC path was written to match so that
 * swapping the mechanism does not quietly change how long a leaked URL is worth
 * something. Anyone holding one can read that object until it expires; that is
 * the design, not an oversight, and it is why the delivery kill switch is checked
 * when a URL is **issued** rather than when it is redeemed.
 */
export const assetUrl = async (input: {
  readonly audioVersionId: string;
  /** The asset's storage key, or `null` when there is no such asset yet. */
  readonly storageKey: string | null;
}): Promise<string | null> => {
  if (input.storageKey === null) return null;

  const backend = storageBackend();

  if (backend.kind === "filesystem") {
    /**
     * The filename, not the key.
     *
     * The route's own URL addresses an asset by version and filename, because
     * the version is what it authorises against — the key's owner and job
     * segments are storage layout, and putting them in a URL would publish the
     * account a recording belongs to.
     */
    const filename = input.storageKey.split("/").pop();
    if (filename === undefined) {
      throw new Error(`asset key has no filename: ${input.storageKey}`);
    }
    return signAssetUrl({ audioVersionId: input.audioVersionId, filename });
  }

  return await getSignedUrl(
    backend.client,
    new GetObjectCommand({ Bucket: backend.bucket, Key: input.storageKey }),
    { expiresIn: DELIVERY.signedUrlMaxSeconds },
  );
};
