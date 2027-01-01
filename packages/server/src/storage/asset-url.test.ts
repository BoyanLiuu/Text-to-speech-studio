import { tmpdir } from "node:os";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Which URL the reader is handed, on the filesystem.
 *
 * Only the filesystem branch is exercised here, deliberately: selecting S3 means
 * `ASSET_BUCKET` in the environment, which this package reads once at import and
 * validates — so a test that flipped it would have to reload the module graph,
 * and what it would then assert is that `getSignedUrl` was called, which is a
 * test of the AWS SDK.
 *
 * What is worth pinning instead is the part this file actually decides: that a
 * key with no asset yields no URL, and that the URL it does yield addresses the
 * asset by **version and filename** rather than by storage key. The S3 branch is
 * covered by the first deploy, and `DEPLOYMENT_REVIEW.md` §3 says as much.
 *
 * The environment is set before the dynamic import, as `store.test.ts` does and
 * for the same reason: `storage/env.ts` validates at import, so a static import
 * would throw before `beforeAll` could supply anything.
 */

let assetUrl: typeof import("./asset-url.ts").assetUrl;
let signAssetUrl: typeof import("./signing.ts").signAssetUrl;

beforeAll(async () => {
  process.env.ASSET_ROOT = await mkdtemp(join(tmpdir(), "readalong-url-"));
  process.env.ASSET_URL_SECRET ??= "a".repeat(32);
  // Unset, so the filesystem branch is the one under test. Named rather than
  // assumed: a machine with this exported would otherwise silently test S3.
  delete process.env.ASSET_BUCKET;
  ({ assetUrl } = await import("./asset-url.ts"));
  ({ signAssetUrl } = await import("./signing.ts"));
});

const VERSION = "ver_asset_url_test";

describe("assetUrl on the filesystem", () => {
  it("has no URL for an asset that does not exist", async () => {
    // `null` in, `null` out — an asset the worker has not produced yet is not an
    // error, and the reader renders "not ready" rather than a broken link.
    expect(
      await assetUrl({ audioVersionId: VERSION, storageKey: null }),
    ).toBeNull();
  });

  it("addresses the asset by version and filename, not by storage key", async () => {
    /**
     * The assertion that keeps the account out of the URL.
     *
     * Keys are `owners/<ownerId>/jobs/<jobId>/audio.m4a`. Signing the whole key
     * into a path would publish which account a recording belongs to, to anyone
     * who sees the URL — a log, a referrer, a shared link. The route authorises
     * against the *version*, so that is what the URL carries.
     */
    const url = await assetUrl({
      audioVersionId: VERSION,
      storageKey: "owners/owner-uuid/jobs/job-uuid/audio.m4a",
    });

    expect(url).not.toBeNull();
    expect(url).toContain("audio.m4a");
    expect(url).not.toContain("owner-uuid");
    expect(url).not.toContain("job-uuid");
  });

  it("produces exactly what the route's own signer produces", async () => {
    // The same URL, or the asset route rejects what the reader was given. Two
    // ways of building one string is two ways for them to diverge, and the
    // symptom would be a 401 on playback with both halves looking correct.
    const storageKey = "owners/o/jobs/j/marks.jsonl";
    const url = await assetUrl({ audioVersionId: VERSION, storageKey });

    expect(url).toBe(
      signAssetUrl({ audioVersionId: VERSION, filename: "marks.jsonl" }),
    );
  });
});
