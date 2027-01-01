import { prisma } from "@readalong/server/database";
// `filesystemAssetStore` by name, not the configured `assetStore()`. These
// checks are about the route that serves bytes from disk, and they write the
// fixture bytes themselves — resolving the store from configuration would make
// the suite's behaviour depend on whether a bucket happens to be set.
import { filesystemAssetStore, signAssetUrl } from "@readalong/server/storage";
import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Every request in this file is the owner's.
 *
 * The reader-bundle route is wrapped in `authorized`, so it needs a subject —
 * and unlike `contract.check.ts` nothing here varies it, because the asset route
 * these tests are actually about authenticates by **signed URL** and takes no
 * session at all. One constant mock is the honest shape.
 */
vi.mock("@/lib/http/clerk-subject", () => ({
  clerkSubject: () => Promise.resolve(OWNER),
  clerkProfile: () => Promise.resolve({ displayName: null, email: null }),
}));
import { readerBundleSchema } from "@readalong/shared/contracts";
import { GET as assetRoute } from "./audio-versions/[id]/assets/[file]/route";
import { GET as readerRoute } from "./audio-versions/[id]/reader/route";

/**
 * Serving asset bytes: what authorizes a request, and what a seek gets back.
 *
 * The range cases are here rather than beside `parseRange` because the parser is
 * only half of it — the other half is whether the bytes that come back are the
 * ones the header asked for, and that needs a real file, a real row and the real
 * handler. A parser that is right while the stream is off by one produces audio
 * that plays and drifts.
 *
 * ### The authorization model changed, and these cases with it
 *
 * This route was behind `authorized` and re-checked ownership per request. Both
 * were right in principle and useless in fact: **`<audio src="…">` cannot send a
 * custom header**, so a real browser got 401 and reported "this browser cannot
 * play this audio format" — while every case in this file passed, because they
 * called the handler as a function and built the header by hand.
 *
 * It now verifies a signature instead, issued by the reader route, which is
 * behind `authorized` and does filter by owner. So the cases here are about the
 * signature: a request without one, with a forged one, and with an expired one.
 * Ownership has its own case through the bundle.
 */

const OWNER = "user_check_assets_check";

/** 600 bytes of distinguishable content, so a wrong slice cannot look right. */
const BODY = Buffer.from(
  Array.from({ length: 600 }, (_unused, index) => index % 251),
);

let ownerId = "";
let versionId = "";
let storageKey = "";

const params = (id: string, file: string) => ({
  params: Promise.resolve({ id, file }),
});

/**
 * A signed request, as the reader would make it.
 *
 * `identity` is gone from here on purpose: the route does not look at one, and a
 * test that kept sending it would be asserting against a mechanism that no
 * longer exists.
 */
const get = (
  id: string,
  file: string,
  options: { range?: string; query?: string } = {},
) => {
  const url =
    options.query === undefined
      ? signAssetUrl({ audioVersionId: id, filename: file })
      : `/api/v1/audio-versions/${id}/assets/${file}${options.query}`;

  return assetRoute(
    new Request(`http://localhost${url}`, {
      headers: options.range === undefined ? {} : { range: options.range },
    }),
    params(id, file),
  );
};

beforeAll(async () => {
  // One account. A stranger was created here for an ownership case the route no
  // longer answers — ownership is now settled at issuance, by the reader route —
  // and a fixture nothing uses is one more thing to keep true.
  await prisma.user.upsert({
    where: { clerkUserId: OWNER },
    update: { allowlisted: true },
    create: { clerkUserId: OWNER, allowlisted: true },
  });
  const owner = await prisma.user.findUniqueOrThrow({
    where: { clerkUserId: OWNER },
  });
  ownerId = owner.id;

  const admitted = await admitDraft("Assets", "Words for the asset check.");
  if (!admitted.ok) throw new Error("fixture refused");
  const document = await prisma.document.create({
    data: {
      ownerId,
      title: admitted.title,
      currentText: admitted.canonicalText,
      currentTextHash: admitted.hash,
      codePointCount: admitted.codePointCount,
      searchKey: "assets",
      titleSortKey: "assets",
    },
  });
  const snapshot = await prisma.contentSnapshot.create({
    data: {
      documentId: document.id,
      text: admitted.canonicalText,
      hash: admitted.hash,
      normalizationVersion: admitted.normalizationVersion,
      codePointCount: admitted.codePointCount,
      byteCount: admitted.utf8ByteCount,
    },
  });
  const version = await prisma.audioVersion.create({
    data: {
      documentId: document.id,
      snapshotId: snapshot.id,
      capability: "AUDIO_ONLY",
      voiceId: "Joanna",
      languageCode: "en-US",
      sizeBytes: BODY.length,
      durationMs: 5_000,
    },
  });
  versionId = version.id;

  storageKey = `owners/${ownerId}/jobs/${version.id}/audio.m4a`;
  await filesystemAssetStore.put(storageKey, new Uint8Array(BODY));
  await prisma.asset.create({
    data: {
      audioVersionId: version.id,
      type: "AUDIO",
      storageKey,
      sizeBytes: BODY.length,
      checksum: "sha-test",
      state: "READY",
    },
  });
});

afterAll(async () => {
  await filesystemAssetStore.remove(storageKey);
  await prisma.user.deleteMany({
    where: { clerkUserId: OWNER },
  });
  await prisma.$disconnect();
});

describe("serving an asset", () => {
  it("returns the whole file, typed from its extension", async () => {
    const response = await get(versionId, "audio.m4a");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mp4");
    expect(response.headers.get("content-length")).toBe(String(BODY.length));
    // Without this some players will not attempt to seek at all, even though
    // every range request would be honoured.
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BODY);
  });

  it("returns exactly the bytes a range asked for", async () => {
    const response = await get(versionId, "audio.m4a", {
      range: "bytes=100-199",
    });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(
      `bytes 100-199/${BODY.length}`,
    );
    expect(response.headers.get("content-length")).toBe("100");
    // The bytes themselves, compared against the slice. A parser that is right
    // while the stream is off by one is audio that plays and drifts.
    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      BODY.subarray(100, 200),
    );
  });

  it("returns the last bytes for a suffix range", async () => {
    const response = await get(versionId, "audio.m4a", { range: "bytes=-50" });

    expect(response.status).toBe(206);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      BODY.subarray(BODY.length - 50),
    );
  });

  it("answers 416 with the real length for a range past the end", async () => {
    const response = await get(versionId, "audio.m4a", {
      range: "bytes=99999-",
    });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe(
      `bytes */${BODY.length}`,
    );
  });

  it("refuses a request with no signature at all", async () => {
    // What a browser sends if somebody types the path by hand, and what the
    // reader used to send before the bundle started signing.
    expect((await get(versionId, "audio.m4a", { query: "" })).status).toBe(401);
  });

  it("refuses a forged signature", async () => {
    const honest = signAssetUrl({
      audioVersionId: versionId,
      filename: "audio.m4a",
    });
    const expires = new URL(`http://x${honest}`).searchParams.get("expires");

    expect(
      (
        await get(versionId, "audio.m4a", {
          query: `?expires=${expires}&signature=${"A".repeat(43)}`,
        })
      ).status,
    ).toBe(401);
  });

  it("refuses a signature whose expiry has been pushed out", async () => {
    // The tamper that matters: a held URL is a bearer credential for fifteen
    // minutes, and the only thing stopping it being one forever is that the
    // expiry is inside the signature.
    const honest = signAssetUrl({
      audioVersionId: versionId,
      filename: "audio.m4a",
    });
    const signature = new URL(`http://x${honest}`).searchParams.get(
      "signature",
    );
    const farFuture = Math.floor(Date.now() / 1000) + 86_400;

    expect(
      (
        await get(versionId, "audio.m4a", {
          query: `?expires=${farFuture}&signature=${signature}`,
        })
      ).status,
    ).toBe(401);
  });

  it("refuses an expired signature", async () => {
    const past = Math.floor(Date.now() / 1000) - 10;
    // Signed honestly for a moment that has gone, which is the state a reader
    // left open overnight is in.
    const honest = signAssetUrl({
      audioVersionId: versionId,
      filename: "audio.m4a",
    });
    const signature = new URL(`http://x${honest}`).searchParams.get(
      "signature",
    );

    expect(
      (
        await get(versionId, "audio.m4a", {
          query: `?expires=${past}&signature=${signature}`,
        })
      ).status,
    ).toBe(401);
  });

  it("refuses a filename that does not match the stored key", async () => {
    // The extension is the only record of the container format. Serving these
    // bytes as `audio.mp3` hands over a file that will not open.
    expect((await get(versionId, "audio.mp3")).status).toBe(404);
  });

  it("refuses an asset type this recording does not have", async () => {
    expect((await get(versionId, "marks.jsonl")).status).toBe(404);
  });

  it("is the URL the reader bundle hands out", async () => {
    // The link between the two halves. The bundle builds its URL from the stored
    // key's filename, and this route refuses a filename that does not match the
    // key — so a bundle that guessed the extension would hand the reader a 404
    // and nothing short of fetching it would say so.
    const bundle = readerBundleSchema.parse(
      await (
        await readerRoute(
          new Request(
            `http://localhost/api/v1/audio-versions/${versionId}/reader`,
          ),
          { params: Promise.resolve({ id: versionId }) },
        )
      ).json(),
    );

    expect(bundle.audioUrl).toMatch(
      new RegExp(
        `^/api/v1/audio-versions/${versionId}/assets/audio\\.m4a\\?expires=\\d+&signature=`,
      ),
    );
    // No marks asset exists, and the bundle says so rather than pointing at one.
    expect(bundle.marksUrl).toBeNull();
    // Playable, so no reason is given — the reader renders a working transport.
    expect(bundle.unavailable).toBeNull();
    // macOS `say`, not Polly. Real speech, still a development fixture, and the
    // flag is how the reader says so instead of presenting it as provider output.
    expect(bundle.synthetic).toBe(true);
    // The asset's own measured duration, not the job's estimate.
    expect(bundle.durationMs).toBe(5_000);

    // And it resolves, exactly as given — no header, no session, which is the
    // whole point: this is the request an `<audio>` element makes.
    const response = await assetRoute(
      new Request(`http://localhost${bundle.audioUrl ?? ""}`),
      params(versionId, "audio.m4a"),
    );
    expect(response.status).toBe(200);
  });

  it("answers 404, not 500, when the bytes have gone missing", async () => {
    // Reachable by deleting `ASSET_ROOT`, which is gitignored and ephemeral
    // while the database remembers every recording in it — a state reached once
    // already, by hand, while cleaning up after an end-to-end run. Before this
    // the `ENOENT` escaped as a 500 on every recording in the library.
    await filesystemAssetStore.remove(storageKey);

    expect((await get(versionId, "audio.m4a")).status).toBe(404);

    await filesystemAssetStore.put(storageKey, new Uint8Array(BODY));
  });

  it("refuses to issue a URL while delivery is paused", async () => {
    /**
     * §10 checks the delivery switch at signed URL issuance, not at redemption:
     * an issued URL is a credential already granted, and "existing provider work
     * and issued URLs may continue".
     *
     * Refused outright rather than answering a bundle with null URLs — the
     * reader reads a null `audioUrl` as "the assets are not ready", which would
     * send somebody to wait for a worker that has nothing to do.
     */
    await prisma.runtimeControls.update({
      where: { id: "singleton" },
      data: { deliveryEnabled: false },
    });

    try {
      const response = await readerRoute(
        new Request(
          `http://localhost/api/v1/audio-versions/${versionId}/reader`,
        ),
        { params: Promise.resolve({ id: versionId }) },
      );
      expect(response.status).toBe(503);
      const body = (await response.json()) as { error: { code: string } };
      // The code is what the reader branches on, and what an operator greps for.
      expect(body.error.code).toBe("DELIVERY_DISABLED");

      // A URL issued before the pause still works, which is the half the switch
      // deliberately does not take away.
      expect((await get(versionId, "audio.m4a")).status).toBe(200);
    } finally {
      // In a `finally`: these rows belong to the running application, and a
      // failure here would otherwise leave playback paused for whoever looks
      // next.
      await prisma.runtimeControls.update({
        where: { id: "singleton" },
        data: { deliveryEnabled: true },
      });
    }
  });

  it("stops serving once removal has begun", async () => {
    // §4 keeps a version listed and unusable until removal is confirmed. A URL
    // that still works is the "unusable" half not being honoured.
    await prisma.asset.updateMany({
      where: { audioVersionId: versionId },
      data: { state: "DELETING" },
    });

    expect((await get(versionId, "audio.m4a")).status).toBe(404);

    await prisma.asset.updateMany({
      where: { audioVersionId: versionId },
      data: { state: "READY" },
    });
  });
});
