import { usageDetailSchema } from "@readalong/shared/contracts";
import {
  deriveStorageBreakdown,
  reclaimableBytes,
} from "@readalong/shared/usage";
import { apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import {
  listDocumentTitles,
  listOwnerVersions,
  readLedger,
  readUsageSummary,
} from "@readalong/server/repositories";

/**
 * How many ledger entries the page shows.
 *
 * Now simply a row limit. It used to be a limit on *jobs*, with an argument
 * about why `n` jobs supply the newest `n` derived entries — true, and no longer
 * needed: the events are rows, so the newest `n` of them is a query.
 */
const LEDGER_LIMIT = 20;

/**
 * The usage page: the summary, a storage breakdown and recent ledger entries.
 *
 * Separate from `/usage` because the dashboard embeds that one, and assembling a
 * per-document breakdown on every home-page load is work nobody asked for.
 *
 * The storage breakdown comes from `packages/shared` — the same
 * `deriveStorageBreakdown` and `reclaimableBytes` the mock calls, because a
 * second implementation of "which bytes are reclaimable" is how the meter and
 * the list beneath it come to disagree.
 *
 * The ledger no longer does. It used to be `deriveLedger` over the jobs, which
 * was the best a backend with no event record could do and could not represent a
 * retry: a job carries one running total, so the entry was a lump dated at
 * acceptance and the retry that committed the money showed nothing. These are
 * now the recorded events. The mock still derives, and still must — it has no
 * ledger — which is a divergence in *history*, not in any figure the two agree
 * on.
 *
 * The four reads go in parallel and nothing here writes. That is worth saying
 * because the mock's version of this handler cannot: reading jobs there
 * *materializes* finished ones, so it has to read them before snapshotting the
 * versions or the two storage figures disagree until a reload. Here the stages
 * are rows and a read is a read.
 */
export const GET = authorized(async (user) => {
  const [summary, titles, versions, ledger] = await Promise.all([
    readUsageSummary(user.id),
    listDocumentTitles(user.id),
    listOwnerVersions(user.id),
    readLedger(user.id, LEDGER_LIMIT),
  ]);

  const breakdown = deriveStorageBreakdown(titles, versions);

  return apiOk(usageDetailSchema, {
    summary,
    storage: {
      ...breakdown,
      reclaimableBytes: reclaimableBytes(breakdown),
    },
    ledger,
  });
});
