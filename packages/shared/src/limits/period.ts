/**
 * Which jobs count against this month's synthesis cap.
 *
 * `COST.monthlySynthesisCapMicrodollars` is "per calendar month", and **both**
 * implementations summed every job the owner had ever had against it. Four
 * dollars of successful recordings spread over two months left every request in
 * the third permanently refused, while the usage page went on showing allowance
 * remaining — two numbers for one budget, and the one that spends money never
 * reset.
 *
 * In `shared` because the figure the usage page reports and the figure admission
 * spends against have to be the same figure. The mock's `deriveUsage` already
 * took a `period` argument and did not use it for anything.
 *
 * UTC, not the viewer's timezone: an accounting period that moved with whoever
 * was looking would let the same month be billed twice by flying west.
 */

/** The `YYYY-MM` this instant falls in, in UTC. */
export const accountingPeriod = (at: Date = new Date()): string =>
  at.toISOString().slice(0, 7);

/** The first instant of that period, for a `createdAt >=` bound. */
export const periodStart = (at: Date = new Date()): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

/** Whether a timestamp belongs to the period containing `at`. */
export const withinPeriod = (createdAt: Date, at: Date = new Date()): boolean =>
  createdAt >= periodStart(at);

/**
 * Midnight UTC, for the daily job limit.
 *
 * Here for the same reason `periodStart` is: the dashboard's "x of 20" and the
 * check that actually refuses a generation were computing the boundary
 * separately. They agreed, which is the dangerous kind of duplication — a
 * rolling window or a billing-timezone offset later would move one and not the
 * other.
 *
 * UTC, not the viewer's: counting from their midnight would give someone a fresh
 * allowance by changing timezone.
 */
export const startOfUtcDay = (at: Date = new Date()): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
