import type { AssetType } from "@readalong/shared/domain";
import { apiError, authorized, parseRange } from "@readalong/server/http";
import { findServableAsset } from "@readalong/server/repositories";
import { filesystemAssetStore } from "@readalong/server/storage";

/**
 * The bytes of one asset, to the owner that holds it.
 *
 * ### A stand-in, and known to be one
 *
 * ARCHITECTURE.md §1 says plainly that the browser reads audio and marks
 * "directly via short-lived presigned S3 GET URLs; web never proxies audio".
 * This route proxies audio. It exists because at M06 the bytes are on the
 * filesystem and there is no signer, and it disappears at M09 when the reader
 * bundle starts handing out signed URLs instead — the URL shape changes, nothing
 * else does. Keeping the local path working this way is what lets the reader be
 * exercised a milestone before the storage it will really use.
 *
 * ### Ownership, again
 *
 * The caller already passed `authorized`, and that is not enough: a URL is the
 * most forwardable thing in the product, and the version id inside one is not a
 * capability. `findServableAsset` re-asks whose recording this is, which is the
 * owner filter doing the work rather than the route trusting its own path.
 *
 * ### Range
 *
 * Seeking is the reader's whole point, and a seek is a `Range` request. Without
 * 206 support an element either refetches the entire recording per seek or
 * refuses to seek at all, which reads as "the player is broken" rather than "the
 * server is simple".
 */

type Context = { params: Promise<{ id: string; file: string }> };

/**
 * What to serve a file as, from the name it is stored under.
 *
 * From the extension rather than from the asset type, because the type does not
 * record a container: the local provider emits AAC and only M10's Polly makes
 * "mp3" true. An unknown extension is refused rather than guessed — serving
 * arbitrary bytes as `audio/mpeg` is how a decoder ends up interpreting
 * something that is not audio.
 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  jsonl: "application/x-ndjson",
};

/** Which asset a filename refers to. The two names the worker writes, only. */
const TYPES: Readonly<Record<string, AssetType>> = {
  audio: "AUDIO",
  marks: "MARKS",
};

export const GET = authorized<Context>(async (user, request, context) => {
  const { id, file } = await context.params;

  // Split once from the right: a stored name is `audio.m4a`, and splitting on
  // every dot would read the extension of a name that contains one.
  const dot = file.lastIndexOf(".");
  const stem = dot === -1 ? file : file.slice(0, dot);
  const extension = dot === -1 ? "" : file.slice(dot + 1).toLowerCase();

  const type = TYPES[stem];
  const contentType = CONTENT_TYPES[extension];
  if (type === undefined || contentType === undefined) {
    return apiError("NOT_FOUND", "No such asset.");
  }

  const asset = await findServableAsset({
    ownerId: user.id,
    audioVersionId: id,
    type,
    filename: file,
  });
  // NOT_FOUND for somebody else's recording as well as a missing one: "that
  // exists but is not yours" confirms an id.
  if (asset === null) return apiError("NOT_FOUND", "No such asset.");

  /**
   * The file's own length, not the row's.
   *
   * They agree unless the bytes went missing behind the row's back, and that is
   * a state somebody reaches by deleting `ASSET_ROOT` — a gitignored directory —
   * while the database remembers every recording in it. Answering NOT_FOUND
   * rather than letting `ENOENT` become a 500: the bytes genuinely are not there,
   * the caller can do nothing about it, and a stack trace tells them less than a
   * 404 does.
   *
   * Zero is treated the same way. The asset table's CHECK forbids a zero-byte
   * asset, so a file of no length is one that was truncated, and serving it as a
   * 200 of nothing is how a player reports a corrupt recording instead of a
   * missing one.
   */
  const size = await filesystemAssetStore.size(asset.storageKey);
  if (size === null || size === 0) {
    return apiError("NOT_FOUND", "No such asset.");
  }

  const range = parseRange(request.headers.get("range"), size);

  const headers: Record<string, string> = {
    "content-type": contentType,
    // §8: every private body. An asset is somebody's recording of somebody's
    // text, so no intermediary may keep a copy.
    "cache-control": "no-store",
    // Advertised explicitly. Without it some players will not attempt to seek
    // at all, even though every request would be honoured.
    "accept-ranges": "bytes",
  };

  if (range.kind === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "content-range": `bytes */${size}` },
    });
  }

  const [start, end] =
    range.kind === "partial" ? [range.start, range.end] : [0, size - 1];

  return new Response(
    await filesystemAssetStore.openRange(asset.storageKey, start, end),
    {
      status: range.kind === "partial" ? 206 : 200,
      headers: {
        ...headers,
        "content-length": String(end - start + 1),
        ...(range.kind === "partial"
          ? { "content-range": `bytes ${start}-${end}/${size}` }
          : {}),
      },
    },
  );
});
