import { S3Client } from "@aws-sdk/client-s3";
import { storageEnv } from "./env.ts";
import { createS3AssetStore } from "./s3-store.ts";
import { filesystemAssetStore, type AssetStore } from "./store.ts";

/**
 * Which storage this process is using, decided once from configuration.
 *
 * `ASSET_BUCKET` being set is the whole switch — see `env.ts` for why that is one
 * variable and not a backend flag beside a bucket name.
 *
 * ### A discriminated union, not a boolean
 *
 * Almost everything needs only `store`, and `assetStore()` gives it that. But the
 * reader's asset URL has to *behave* differently rather than merely read and
 * write: on disk the product serves bytes from its own route and signs the URL
 * itself, and on S3 the browser fetches the object directly from a presigned URL.
 * That caller needs the client and the bucket name, which a boolean cannot carry
 * — so the shape that answers "which world is this" is the same value that hands
 * over what the world needs.
 *
 * ### Lazy, and that is not an optimisation
 *
 * Constructing an `S3Client` starts AWS's credential resolution, which reads
 * `~/.aws`, environment variables and instance metadata. At import time that
 * would put a credential lookup on the import path of every test in this package
 * — including the whole database suite, which has no business touching an AWS
 * profile. Built on first use instead, and kept: the SDK pools connections per
 * client, so one per call would open a TLS connection per asset.
 */

export type StorageBackend =
  | { readonly kind: "filesystem"; readonly store: AssetStore }
  | {
      readonly kind: "s3";
      readonly store: AssetStore;
      readonly client: S3Client;
      readonly bucket: string;
    };

let cached: StorageBackend | null = null;

export const storageBackend = (): StorageBackend => {
  if (cached !== null) return cached;

  const bucket = storageEnv.ASSET_BUCKET;
  if (bucket === undefined) {
    cached = { kind: "filesystem", store: filesystemAssetStore };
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

  const client = new S3Client({ region });
  cached = {
    kind: "s3",
    bucket,
    client,
    store: createS3AssetStore({ bucket, client }),
  };
  return cached;
};

/** The store alone, which is all most callers want. */
export const assetStore = (): AssetStore => storageBackend().store;
