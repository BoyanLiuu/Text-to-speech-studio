import type { S3Client } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createS3AssetStore } from "./s3-store.ts";

/**
 * The S3 store against a fake client.
 *
 * **What this proves and what it cannot.** It proves the commands carry the
 * right bucket, key, range and checksum, and that a 404 from `HeadObject`
 * becomes `null` rather than a throw. It proves nothing about whether S3 accepts
 * them — the bucket does not exist, and the bucket policy is untested against
 * the service that enforces it. That is the first deploy's job and
 * `DEPLOYMENT_REVIEW.md` says so.
 *
 * A hand-written fake rather than `aws-sdk-client-mock`: the store takes its
 * client as a parameter, so there is nothing to intercept, and a test that reads
 * `sent[0].input` says more plainly what it is checking than a matcher does.
 */

type Sent = { name: string; input: Record<string, unknown> };

/** A client that records what it was asked and answers with what it is told. */
const fakeClient = (replies: unknown[] = []) => {
  const sent: Sent[] = [];
  let next = 0;
  const client = {
    send: (command: { constructor: { name: string }; input: unknown }) => {
      sent.push({
        name: command.constructor.name,
        input: command.input as Record<string, unknown>,
      });
      return Promise.resolve(replies[next++] ?? {});
    },
  };
  return { sent, client: client as unknown as S3Client };
};

const BUCKET = "readalong-assets-test";
const KEY = "owners/a/jobs/b/audio.m4a";
const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

describe("createS3AssetStore", () => {
  it("writes the bytes and reports a hex checksum", async () => {
    // Hex, because the `assets` row stores hex and the filesystem store writes
    // hex. Two implementations of one port must not disagree about the format
    // of a column they both fill — a mismatch would surface as a checksum that
    // never verifies, long after the upload.
    const { sent, client } = fakeClient();
    const store = createS3AssetStore({ client, bucket: BUCKET });

    const stored = await store.put(KEY, BYTES);

    expect(stored.sizeBytes).toBe(5);
    expect(stored.checksum).toBe(
      createHash("sha256").update(BYTES).digest("hex"),
    );
    expect(sent[0].name).toBe("PutObjectCommand");
    expect(sent[0].input).toMatchObject({ Bucket: BUCKET, Key: KEY });
  });

  it("asks S3 to verify the upload, not just record a number", async () => {
    // `ChecksumSHA256` is base64 while the row is hex, and both come from one
    // digest. A checksum the writer computes and nobody checks is a value, not
    // a guarantee: with this set, S3 rejects a corrupted upload instead of
    // storing it and letting a later read discover the problem.
    const { sent, client } = fakeClient();
    const store = createS3AssetStore({ client, bucket: BUCKET });

    await store.put(KEY, BYTES);

    expect(sent[0].input.ChecksumSHA256).toBe(
      createHash("sha256").update(BYTES).digest("base64"),
    );
  });

  it("asks for an inclusive byte range", async () => {
    /**
     * The assertion that would catch an off-by-one nobody notices.
     *
     * The port documents `end` as inclusive so that HTTP's `Range`, S3's and the
     * port all mean the same thing. Getting it wrong truncates the final chunk
     * of every seek — which some players tolerate silently and some report as a
     * corrupt file, so the bug arrives as "audio is broken on one device".
     */
    const { sent, client } = fakeClient([
      { Body: { transformToWebStream: () => new ReadableStream() } },
    ]);
    const store = createS3AssetStore({ client, bucket: BUCKET });

    await store.openRange(KEY, 0, 99);

    expect(sent[0].input.Range).toBe("bytes=0-99");
  });

  it("answers null for a key that is not there", async () => {
    // Not a throw. "The row says this exists and the bytes do not" is a
    // reachable state rather than an exception — somebody can empty a bucket
    // while the database remembers everything.
    const notFound = Object.assign(new Error("not found"), {
      name: "NotFound",
    });
    const client = {
      send: () => Promise.reject(notFound),
    } as unknown as S3Client;

    const store = createS3AssetStore({ client, bucket: BUCKET });
    expect(await store.size(KEY)).toBeNull();
  });

  it("rethrows anything that is not a missing key", async () => {
    /**
     * The assertion that stops a storage outage reading as an empty library.
     *
     * A permission problem or a throttle must not be flattened into "absent":
     * `size` returning null is how the product decides an asset is gone, and
     * answering that for an `AccessDenied` would make a misconfigured bucket
     * look like a user with no recordings. The filesystem store applies the same
     * rule to anything that is not `ENOENT`.
     */
    const denied = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    const client = {
      send: () => Promise.reject(denied),
    } as unknown as S3Client;

    const store = createS3AssetStore({ client, bucket: BUCKET });
    await expect(store.size(KEY)).rejects.toThrow("denied");
  });

  it("treats removing a key that was never there as success", async () => {
    // §4 requires the second phase of removal to be retryable after a crash.
    // S3 answers 204 for a missing key, so this is the service's behaviour
    // rather than something the store arranges — asserted so that a future
    // "improvement" that checks existence first has to argue with a test.
    const { sent, client } = fakeClient();
    const store = createS3AssetStore({ client, bucket: BUCKET });

    await expect(store.remove(KEY)).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0].name).toBe("DeleteObjectCommand");
  });

  it("returns a real Uint8Array, not whatever the SDK hands back", async () => {
    // The filesystem store carries a note about never returning a `Buffer`,
    // because a caller that came to rely on `toString("base64")` breaks here.
    // This is the implementation that would not have it.
    const { client } = fakeClient([
      { Body: { transformToByteArray: () => Promise.resolve(BYTES) } },
    ]);
    const store = createS3AssetStore({ client, bucket: BUCKET });

    const read = await store.read(KEY);
    expect(read).toBeInstanceOf(Uint8Array);
    expect([...read]).toEqual([...BYTES]);
  });
});
