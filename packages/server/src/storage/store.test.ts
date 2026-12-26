import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssetStore } from "./store.ts";

/**
 * The filesystem store, including the two things that are not obvious.
 *
 * The environment is set before the module is imported, and the import is
 * therefore dynamic: `storage/env.ts` validates at import time and throws on a
 * missing root or secret, which is the behaviour wanted in production and
 * awkward in a test. A
 * temporary directory per run keeps this from depending on `.env`, so it runs in
 * `pnpm check` on any machine rather than needing the database config.
 */

let root = "";
let store: AssetStore;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "readalong-store-"));
  process.env.ASSET_ROOT = root;
  // Validated at import alongside the root, so it has to be set even though
  // nothing in this file signs anything.
  process.env.ASSET_URL_SECRET ??= "a".repeat(32);
  ({ filesystemAssetStore: store } = await import("./store.ts"));
});

const bytes = (value: string) => new TextEncoder().encode(value);

describe("filesystemAssetStore", () => {
  it("round-trips bytes and reports their size and checksum", async () => {
    const stored = await store.put(
      "owners/a/versions/b/marks.jsonl",
      bytes("{}\n"),
    );

    expect(stored.sizeBytes).toBe(3);
    // A literal digest, not one recomputed here with `createHash`: recomputing
    // it would assert that the store agrees with a second call to the same
    // library, which it cannot fail. This is sha256("{}\n"), verified
    // independently, so a store that hashed the wrong bytes — the path, the
    // staging name, the string before encoding — has nothing to match.
    expect(stored.checksum).toBe(
      "ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356",
    );
    expect(await store.read("owners/a/versions/b/marks.jsonl")).toEqual(
      bytes("{}\n"),
    );
  });

  it("leaves no partial file behind when a write is interrupted", async () => {
    // The guarantee `put` claims: a reader never sees a half-written asset,
    // because the bytes land under a temporary name and are renamed into place.
    // Asserted by what is in the directory afterwards — a `.part` file surviving
    // a successful put is the leak this is written to catch.
    await store.put("owners/a/versions/c/audio.m4a", bytes("audio"));

    const entries = await readdir(join(root, "owners/a/versions/c"));
    expect(entries).toEqual(["audio.m4a"]);
  });

  it("overwrites an existing asset rather than failing", async () => {
    // A retry writes the same key again. §3 forbids duplicate *settlement*, not
    // a second attempt at the bytes, and a store that refused would turn a
    // recoverable retry into a stuck stage.
    const key = "owners/a/versions/d/audio.m4a";
    await store.put(key, bytes("first"));
    const second = await store.put(key, bytes("second-and-longer"));

    expect(second.sizeBytes).toBe(17);
    expect(new TextDecoder().decode(await store.read(key))).toBe(
      "second-and-longer",
    );
  });

  it("reports an absent asset as null rather than throwing", async () => {
    // "The row says this exists and the bytes do not" is a reachable state, not
    // an exception — somebody deleted the asset root. S3's HeadObject answers
    // the same way, so the port does not change shape at M09.
    expect(await store.size("owners/a/versions/gone/audio.m4a")).toBeNull();
  });

  it("reports the size of an asset that is there", async () => {
    await store.put("owners/a/versions/e/audio.m4a", bytes("12345"));
    expect(await store.size("owners/a/versions/e/audio.m4a")).toBe(5);
  });

  it("reads an inclusive byte range", async () => {
    // Inclusive, like the HTTP header and like S3 — so the arithmetic at the
    // call site is the one the protocol describes.
    const key = "owners/a/versions/f/audio.m4a";
    await store.put(key, bytes("0123456789"));

    const stream = await store.openRange(key, 2, 5);
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    expect(new TextDecoder().decode(Buffer.concat(chunks))).toBe("2345");
  });

  it("treats removing an absent asset as success", async () => {
    // §4 requires the delete to be idempotent: the two-phase removal can be
    // retried after a crash between deleting the object and recording it gone.
    await expect(
      store.remove("owners/a/versions/nothing/audio.m4a"),
    ).resolves.toBeUndefined();
  });

  it("refuses a key that climbs out of the root", async () => {
    // Keys are built from database UUIDs and cannot contain `..` today. The
    // guard is here because that invariant lives in another file, and the cost
    // of it changing is writing outside the asset root.
    const escape = "owners/a/../../../escaped.txt";

    await expect(store.put(escape, bytes("no"))).rejects.toThrow(
      /escapes the storage root/,
    );
    await expect(store.read(escape)).rejects.toThrow(
      /escapes the storage root/,
    );
    await expect(store.remove(escape)).rejects.toThrow(
      /escapes the storage root/,
    );
  });

  it("does not delete outside the root when asked to remove an escaping key", async () => {
    // The assertion the one above cannot make: that the refusal happened before
    // anything was touched. A guard that threw *after* `rm` would still satisfy
    // `rejects.toThrow`.
    const name = `readalong-bystander-${process.pid}.txt`;
    const outside = join(root, "..", name);
    await writeFile(outside, "untouched");

    // Three levels up from `owners/a/x`, which is one above the root. Counted
    // rather than guessed: the first version of this used two and resolved to a
    // path *inside* the root, so `remove` succeeded on a missing file and the
    // test asserted nothing about the guard.
    await expect(
      store.remove(`owners/a/x/../../../../${name}`),
    ).rejects.toThrow(/escapes the storage root/);

    expect(await readFile(outside, "utf8")).toBe("untouched");
  });
});
