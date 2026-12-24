import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { storageEnv } from "./env.ts";

/**
 * Where asset bytes go, behind the interface S3 will implement at M09.
 *
 * A port with one implementation is usually premature, and this one is not: the
 * whole point of M06 is to run the generation pipeline with every provider
 * replaced by something local, so that M09 swaps implementations rather than
 * rewriting callers. The methods are the four operations §4 describes — put,
 * read, mark-and-delete, and nothing else — chosen because S3 can honour them,
 * not because a filesystem makes them convenient.
 *
 * `put` is **atomic and idempotent**: it writes to a temporary name and renames,
 * so a crash mid-write leaves no half-file for a later read to validate and
 * accept. Rename within one filesystem is atomic on POSIX, which is why the
 * temporary file is placed beside its target rather than in `/tmp`.
 */

export type StoredAsset = {
  readonly sizeBytes: number;
  /** SHA-256 of the bytes as written, so a later read can prove it got them. */
  readonly checksum: string;
};

export type AssetStore = {
  put(key: string, bytes: Uint8Array): Promise<StoredAsset>;
  read(key: string): Promise<Uint8Array>;
  /** Idempotent: removing what is not there is a success, per §4. */
  remove(key: string): Promise<void>;
};

/**
 * The absolute path a key resolves to, refusing anything that escapes the root.
 *
 * Keys are built from database UUIDs and cannot currently contain `..`, so this
 * guards an invariant held in another file. That is the point: a path check
 * written where the path is used keeps holding when the key builder changes, and
 * the cost of being wrong here is writing or deleting outside the asset root.
 */
const assetPath = (key: string): string => {
  const root = resolve(storageEnv.ASSET_ROOT);
  const path = resolve(join(root, key));

  if (path !== root && !path.startsWith(root + sep)) {
    throw new Error(`asset key escapes the storage root: ${key}`);
  }
  return path;
};

export const filesystemAssetStore: AssetStore = {
  async put(key, bytes) {
    const path = assetPath(key);
    await mkdir(dirname(path), { recursive: true });

    // Written beside the target, not in the system temporary directory: `rename`
    // is only atomic within one filesystem, and `/tmp` is frequently another.
    // The suffix is unique so two attempts at the same key cannot share a
    // temporary file and truncate each other.
    const staging = `${path}.${process.pid}.${Date.now()}.part`;
    try {
      await writeFile(staging, bytes);
      await rename(staging, path);
    } catch (error) {
      await rm(staging, { force: true });
      throw error;
    }

    return {
      sizeBytes: bytes.byteLength,
      checksum: createHash("sha256").update(bytes).digest("hex"),
    };
  },

  async read(key) {
    const buffer = await readFile(assetPath(key));

    // A plain `Uint8Array`, not the `Buffer` Node hands back. `Buffer` is a
    // subclass, so returning it satisfies the type and quietly offers callers
    // methods S3's implementation will not have at M09 — `toString("base64")`
    // being the obvious trap. A view rather than a copy: the offset and length
    // are explicit because a `Buffer` may sit inside a larger pooled allocation.
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  },

  async remove(key) {
    // `force` makes a missing file a success. §4 requires the delete to be
    // idempotent because the two-phase removal may be retried after a crash
    // between deleting the object and recording that it is gone.
    await rm(assetPath(key), { force: true });
  },
};
