import { readerBundleSchema } from "@readalong/shared/contracts";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import {
  readReaderBundle,
  reportControls,
} from "@readalong/server/repositories";
import { assetUrl } from "@readalong/server/storage";

/**
 * Everything the reader needs for one recording.
 *
 * Serves the recording's **own snapshot text**, which the real backend can do
 * and phase 1 could not: admission writes a `ContentSnapshot` for the exact text
 * it synthesizes, so `snapshotIsExact` is true here rather than false for
 * everything but the bundled fixture.
 *
 * **This route is where asset URLs are signed**, and it is the only place that
 * may be: it is behind `authorized`, and `readReaderBundle` filters by owner, so
 * by the time a URL is issued the ownership question has been answered. The
 * asset route then verifies only the signature, because `<audio src="…">` cannot
 * send a header and a session check there made every recording unplayable while
 * every test passed.
 *
 * The repository returns filenames and this composes the URLs, rather than the
 * other way round: signing needs `ASSET_URL_SECRET`, and a repository importing
 * the signer would make every route in the app require a secret only this one
 * needs.
 */
type Context = { params: Promise<{ id: string }> };

export const GET = authorized<Context>(async (user, _request, context) => {
  const { id } = await context.params;

  const bundle = await readReaderBundle(user.id, id);
  // NOT_FOUND for another owner's recording as well as a missing one.
  if (bundle === null) return apiError("NOT_FOUND", "No such recording.");

  /**
   * The delivery switch, checked where §10 says: at signed URL issuance.
   *
   * Not when a URL is redeemed. An issued URL is a credential that has already
   * been granted, and §10 is explicit that "existing provider work and issued
   * URLs may continue" — so flipping this stops new listeners and leaves anyone
   * mid-recording alone, for up to the fifteen minutes their URL has left.
   *
   * Refused outright rather than answering a bundle with null URLs. The reader
   * reads a null `audioUrl` as "the assets are not ready", which is a different
   * thing from "delivery is switched off" and would send somebody to wait for a
   * worker that has nothing to do.
   */
  if (!(await reportControls()).deliveryEnabled) {
    return apiError(
      "DELIVERY_DISABLED",
      "Playback is paused. The recording is intact and nothing has been lost.",
    );
  }

  /**
   * The keys become URLs here, good for fifteen minutes (§10).
   *
   * `assetUrl` decides *which kind* of URL from configuration: this route's own
   * signed path while assets are on disk, a presigned S3 GET once they are in a
   * bucket. The reader cannot tell the difference, which is the point — both are
   * a URL that carries its own authorisation, because `<audio src>` cannot send
   * a header.
   *
   * In parallel: two independent signings, and on S3 each is a small amount of
   * local crypto rather than a network call, but sequencing them would still be
   * two awaits for no reason.
   */
  const { audioKey, marksKey, ...rest } = bundle;
  const [audioUrl, marksUrl] = await Promise.all([
    assetUrl({ audioVersionId: id, storageKey: audioKey }),
    assetUrl({ audioVersionId: id, storageKey: marksKey }),
  ]);

  return apiOk(readerBundleSchema, { ...rest, audioUrl, marksUrl });
});
