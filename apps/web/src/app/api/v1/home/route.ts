import { homeSummarySchema } from "@readalong/shared/contracts";
import { apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import {
  countDocuments,
  listActiveJobs,
  listDocumentSummaries,
  readUsageSummary,
} from "@readalong/server/repositories";

/** How many recent documents the dashboard shows. Matches the strip's layout. */
const RECENT_LIMIT = 4;

/**
 * One request for the whole dashboard.
 *
 * Five reads rather than five endpoints, because the page is useless in parts:
 * "you have 400 microdollars left" beside a list that has not loaded yet is a
 * reader deciding whether to generate from half the picture. They are
 * independent, so they go in parallel rather than in five sequential round
 * trips to a pooler in another region.
 *
 * Five reads is **seven queries**: `readUsageSummary` fans out to three of its
 * own. `DATABASE_POOL_MAX` is 5, so two of them wait for a connection — which is
 * `pg` queueing, not an error, and still one wait rather than seven. Worth
 * stating plainly because an earlier version of this comment claimed the five
 * reads took five of the five connections, which would make adding a sixth read
 * here look free when it is not.
 *
 * Nothing here is counted twice. `activeJobs` is the complement of terminal from
 * the shared domain definition, which `listActiveJobs` applies; the dashboard
 * does not re-decide what "running" means, and `NEEDS_RECONCILIATION` appears
 * among the active jobs for the reason the mock's comment gives — it is the one
 * holding a live reservation that nobody can cancel.
 */
export const GET = authorized(async (user) => {
  const [recentDocuments, favoriteDocuments, activeJobs, usage, documentCount] =
    await Promise.all([
      listDocumentSummaries(user.id, { limit: RECENT_LIMIT }),
      listDocumentSummaries(user.id, { favorite: true }),
      listActiveJobs(user.id),
      readUsageSummary(user.id),
      countDocuments(user.id),
    ]);

  return apiOk(homeSummarySchema, {
    recentDocuments,
    favoriteDocuments,
    activeJobs,
    usage,
    documentCount,
  });
});
