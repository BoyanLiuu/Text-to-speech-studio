import { readerBundleSchema } from "@readalong/shared/contracts";
import { apiError, apiOk, authorized } from "@readalong/server/http";
import { readReaderBundle } from "@readalong/server/repositories";

/**
 * Everything the reader needs for one recording.
 *
 * Serves the recording's **own snapshot text**, which the real backend can do
 * and phase 1 could not: admission writes a `ContentSnapshot` for the exact text
 * it synthesizes, so `snapshotIsExact` is true here rather than false for
 * everything but the bundled fixture.
 *
 * What it cannot serve is assets. There is no storage before M09, so the URLs
 * are null and `unavailable` says why — a state the reader already handles, by
 * rendering the transport inert instead of pretending to play. Attaching *some*
 * audio to *some* text is the one thing it must never do (§1).
 */
type Context = { params: Promise<{ id: string }> };

export const GET = authorized<Context>(async (user, _request, context) => {
  const { id } = await context.params;

  const bundle = await readReaderBundle(user.id, id);
  // NOT_FOUND for another owner's recording as well as a missing one.
  if (bundle === null) return apiError("NOT_FOUND", "No such recording.");

  return apiOk(readerBundleSchema, bundle);
});
