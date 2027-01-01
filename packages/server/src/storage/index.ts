/**
 * Where asset bytes live, behind the interface S3 implements at M09.
 *
 * Exported as its own entry point rather than through `./repositories`, because
 * nothing here talks to the database — the separation is what keeps "the only
 * code that talks to Prisma" true of that barrel.
 */
export { assetKey } from "./keys.ts";
export {
  signAssetUrl,
  verifyAssetUrl,
  type SignatureVerdict,
} from "./signing.ts";
export {
  removeAudioVersion,
  removeDocument,
  type RemovalOutcome,
} from "../assets/removal.ts";
export { assetStore, storageBackend, type StorageBackend } from "./resolve.ts";
export { assetUrl } from "./asset-url.ts";
export { createS3AssetStore } from "./s3-store.ts";
export {
  filesystemAssetStore,
  type AssetStore,
  type StoredAsset,
} from "./store.ts";
