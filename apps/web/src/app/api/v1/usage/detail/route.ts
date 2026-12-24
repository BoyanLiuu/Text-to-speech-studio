import { usageDetailSchema } from "@readalong/shared/contracts";
import {
  deriveLedger,
  deriveStorageBreakdown,
  reclaimableBytes,
} from "@readalong/shared/usage";
import { apiOk, authorized } from "@readalong/server/http";
import {
  listDocumentTitles,
  listOwnerVersions,
  listRecentJobs,
  readUsageSummary,
} from "@readalong/server/repositories";

/**
 * How many ledger entries the page shows, and how many jobs that takes.
 *
 * The same number for both, which `listRecentJobs` explains: ordered by last
 * change, `n` jobs provably supply the newest `n` entries. Passed to
 * `deriveLedger` explicitly rather than left to its default, because the
 * guarantee only holds while the two agree.
 */
const LEDGER_LIMIT = 20;

/**
 * The usage page: the summary, a storage breakdown and recent ledger entries.
 *
 * Separate from `/usage` because the dashboard embeds that one, and assembling a
 * per-document breakdown on every home-page load is work nobody asked for.
 *
 * Both derivations come from `packages/shared` — the same `deriveStorageBreakdown`,
 * `reclaimableBytes` and `deriveLedger` the mock calls. What differs between the
 * two implementations is only where the rows come from, which is the point: a
 * second implementation of "which bytes are reclaimable" is how the meter and the
 * list beneath it come to disagree.
 *
 * The four reads go in parallel and nothing here writes. That is worth saying
 * because the mock's version of this handler cannot: reading jobs there
 * *materializes* finished ones, so it has to read them before snapshotting the
 * versions or the two storage figures disagree until a reload. Here the stages
 * are rows and a read is a read.
 */
export const GET = authorized(async (user) => {
  const [summary, titles, versions, jobs] = await Promise.all([
    readUsageSummary(user.id),
    listDocumentTitles(user.id),
    listOwnerVersions(user.id),
    listRecentJobs(user.id, LEDGER_LIMIT),
  ]);

  const breakdown = deriveStorageBreakdown(titles, versions);

  return apiOk(usageDetailSchema, {
    summary,
    storage: {
      ...breakdown,
      reclaimableBytes: reclaimableBytes(breakdown),
    },
    ledger: deriveLedger(jobs, LEDGER_LIMIT),
  });
});
