import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { AssetStore } from "./store.ts";

/**
 * The same port, backed by S3.
 *
 * `AssetStore` was written at M06 against what S3 can honour rather than what a
 * filesystem makes convenient — put, read, remove, size, range — so this is an
 * implementation and not a rewrite. No caller changes.
 *
 * **Nothing here has run against AWS.** The bucket does not exist yet; these
 * tests mock the client. What that cannot tell us is whether the bucket policy
 * permits these calls, which is the first deploy's job to find out.
 *
 * ### The client is injected
 *
 * `createS3AssetStore({ client, bucket })` rather than a module-level client
 * built from environment variables. Two reasons, and the second is the one that
 * matters: a module-level client means importing this file tries to resolve AWS
 * credentials, which would put a credential lookup on the import path of every
 * test in `packages/server`. And it makes the tests plain — a fake with a `send`
 * method, no `aws-sdk-client-mock` dependency and no module interception.
 */

export type S3AssetStoreInput = {
  readonly client: S3Client;
  readonly bucket: string;
};

/**
 * Whether an error from the SDK means "no such object".
 *
 * `HeadObject` answers a bare 404 with no error code in some SDK versions, so
 * both the name and the status are checked. Everything else is rethrown: a
 * permission problem or a throttle is a fault this layer must not flatten into
 * "absent", because that reports a storage outage as an empty library — the same
 * rule the filesystem store applies to anything that is not `ENOENT`.
 */
const isMissing = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const named = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    named.name === "NotFound" ||
    named.name === "NoSuchKey" ||
    named.$metadata?.httpStatusCode === 404
  );
};

export const createS3AssetStore = (input: S3AssetStoreInput): AssetStore => {
  const { client, bucket } = input;

  return {
    async put(key, bytes) {
      /**
       * The checksum is computed here and also handed to S3.
       *
       * Computed because the `assets` row stores hex and the filesystem store
       * produces hex — two implementations of one port must not disagree about
       * the format of a column they both write.
       *
       * Handed over as base64 in `ChecksumSHA256` because S3 then verifies it
       * server-side and rejects a corrupted upload instead of storing it. A
       * checksum the writer computes and nobody checks is a value, not a
       * guarantee.
       */
      const digest = createHash("sha256").update(bytes).digest();

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: bytes,
          ChecksumSHA256: digest.toString("base64"),
        }),
      );

      return {
        sizeBytes: bytes.byteLength,
        checksum: digest.toString("hex"),
      };
    },

    async read(key) {
      const response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      );
      if (response.Body === undefined) {
        throw new Error(`s3 returned no body for ${key}`);
      }
      // `transformToByteArray` gives a real `Uint8Array`, which is what the port
      // promises — the filesystem store carries a note about never handing back
      // a `Buffer`, and this is the implementation that would not have the
      // methods a caller came to rely on.
      return await response.Body.transformToByteArray();
    },

    async remove(key) {
      // Already idempotent: S3 answers 204 for a key that was never there, so
      // §4's requirement that a retried second-phase delete succeed is the
      // service's behaviour rather than something this has to arrange.
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async size(key) {
      try {
        const response = await client.send(
          new HeadObjectCommand({ Bucket: bucket, Key: key }),
        );
        return response.ContentLength ?? null;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async openRange(key, start, end) {
      /**
       * `bytes=start-end`, inclusive at both ends.
       *
       * The port documents `end` as inclusive precisely so this line needs no
       * arithmetic: HTTP's `Range`, S3's `Range` and the port all mean the same
       * thing, and the off-by-one would be a truncated final chunk — which some
       * players tolerate and some report as a corrupt file.
       */
      const response = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          Range: `bytes=${start}-${end}`,
        }),
      );
      if (response.Body === undefined) {
        throw new Error(`s3 returned no body for ${key}`);
      }
      return response.Body.transformToWebStream() as ReadableStream<Uint8Array>;
    },
  };
};
