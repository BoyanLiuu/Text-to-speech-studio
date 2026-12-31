import { deletionResultSchema } from "@readalong/shared/contracts";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { removeAudioVersion } from "@readalong/server/storage";

/**
 * Delete one recording, in two phases.
 *
 * `DELETE` marks it; `DELETE ?confirm=true` removes it and releases the bytes.
 * §4 wants the quota released only once removal is confirmed, and both clients
 * already issue the pair — an earlier version of this route ignored the
 * parameter and hard-deleted on the first call, so the confirm answered 404 and
 * the UI reported a failure for a delete that had succeeded.
 *
 * Nothing happens between the phases before M09, because there is no storage to
 * call. The phases are real regardless: the mark sets a column the reader and
 * the usage page both honour, and the confirm is where the row goes.
 *
 * `accountingRetained` is always true — the jobs that paid for this recording
 * stay, because what was spent outlives the asset.
 */
type Context = { params: Promise<{ id: string }> };

export const DELETE = authorized<Context>(async (user, request, context) => {
  const { id } = await context.params;
  // Exactly `true`, not merely present: `?confirm=0` asking to confirm would be
  // a deletion nobody requested.
  const confirm = new URL(request.url).searchParams.get("confirm") === "true";

  const outcome = await removeAudioVersion({
    ownerId: user.id,
    versionId: id,
    confirm,
  });
  if (outcome === null) return apiError("NOT_FOUND", "No such recording.");

  return apiOk(deletionResultSchema, {
    id,
    state: outcome.state,
    releasedBytes: outcome.releasedBytes,
    accountingRetained: true,
  });
});
