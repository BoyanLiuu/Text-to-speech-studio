import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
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

  /**
   * Bytes stored under this key now, or `null` when there is nothing there.
   *
   * Null rather than a throw, because "the row says this exists and the bytes do
   * not" is a reachable state, not an exception: the asset root is a directory
   * somebody can delete while the database remembers everything. S3's
   * `HeadObject` answers the same way — a 404 for a missing key — so the port
   * does not change shape at M09.
   */
  size(key: string): Promise<number | null>;

  /**
   * A byte range, as a stream.
   *
   * Here because an audio element seeks, and a seek is a `Range` request. Whole-
   * file reads would make every seek re-send the entire recording, and holding a
   * ten-megabyte file in memory per concurrent listener is the other half of the
   * same mistake.
   *
   * `end` is **inclusive**, matching both HTTP's `Range` header and S3's — so
   * the arithmetic at the call site is the same one the protocol describes, and
   * nobody has to remember which of the three conventions this layer chose.
   */
  openRange(
    key: string,
    start: number,
    end: number,
  ): Promise<ReadableStream<Uint8Array>>;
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

  async size(key) {
    try {
      return (await stat(assetPath(key))).size;
    } catch (error) {
      // Only a missing file is an answer; anything else — a permission problem,
      // a broken mount — is a fault this layer must not flatten into "absent",
      // because that would report a storage outage as an empty library.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },

  async openRange(key, start, end) {
    // `createReadStream`'s `end` is inclusive too, so no adjustment — stated
    // because the off-by-one here would be a truncated final chunk, which some
    // decoders tolerate and others fail on, making it look intermittent.
    const stream = createReadStream(assetPath(key), { start, end });
    return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
  },
};
