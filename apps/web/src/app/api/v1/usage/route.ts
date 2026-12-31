import { usageSummarySchema } from "@readalong/shared/contracts";
import { apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { readUsageSummary } from "@readalong/server/repositories";

/**
 * What this account has spent and holds.
 *
 * The money comes from the same budget admission spends against, which is the
 * reason that computation is one function: a dashboard whose figures disagree
 * with the decision to refuse a generation is worse than no dashboard.
 *
 * Storage is summed from the recordings, each carrying the bytes it occupies —
 * so deleting one moves the figure, which is the property that broke when it was
 * derived from a per-document table instead.
 */
export const GET = authorized(async (user) =>
  apiOk(usageSummarySchema, await readUsageSummary(user.id)),
);
