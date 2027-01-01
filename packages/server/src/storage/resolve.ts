import { S3Client } from "@aws-sdk/client-s3";
import { storageEnv } from "./env.ts";
import { createS3AssetStore } from "./s3-store.ts";
import { filesystemAssetStore, type AssetStore } from "./store.ts";

/**
 * Which `AssetStore` this process uses, decided once from configuration.
 *
 * `ASSET_BUCKET` being set is the whole switch — see `env.ts` for why that is one
 * variable and not a backend flag beside a bucket name.
 *
 * ### Lazy, and that is not an optimisation
 *
 * Constructing an `S3Client` starts AWS's credential resolution, which reads
 * `~/.aws`, environment variables and instance metadata. Doing that at import
 * time would put a credential lookup on the import path of every test in this
 * package — including the whole database suite, which has no business touching
 * an AWS profile. Built on first use instead, and kept.
 *
 * ### One client per process
 *
 * The SDK pools connections per client, so a new one per call would open a new
 * TLS connection per asset. Memoised rather than exported as a constant for the
 * reason above.
 */

let cached: AssetStore | null = null;

export const assetStore = (): AssetStore => {
  if (cached !== null) return cached;

  const bucket = storageEnv.ASSET_BUCKET;
  if (bucket === undefined) {
    cached = filesystemAssetStore;
    return cached;
  }

  /**
   * Checked rather than cast.
   *
   * `env.ts` refines the two together, so this cannot fire — and `as string`
   * would assert exactly that, which is the thing a cast is for and the thing it
   * is wrong for: it asserts a shape nothing verified, and it keeps asserting it
   * after somebody edits the refinement. A throw costs one line and fails where
   * the mistake is.
   */
  const region = storageEnv.AWS_REGION;
  if (region === undefined) {
    throw new Error("ASSET_BUCKET is set without AWS_REGION");
  }

  cached = createS3AssetStore({ bucket, client: new S3Client({ region }) });
  return cached;
};
