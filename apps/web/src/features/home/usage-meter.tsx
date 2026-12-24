import type { UsageSummary } from "@readalong/shared/contracts";
import { formatMicrodollars } from "@readalong/shared/limits";
import Link from "next/link";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatBytes } from "@/lib/format";

/**
 * The synthesis budget, shown as three numbers that add up to the cap.
 *
 * `reserved` is the one that needs explaining and the one most dashboards
 * omit: money committed to work that has not settled yet. It is why
 * `available` is not simply `cap − consumed`. A job in flight has already spent
 * its worst case as far as admission is concerned, and showing it any other way
 * would let someone start a job the server will refuse.
 */
export const UsageMeter = ({ usage }: { usage: UsageSummary }) => {
  const { synthesis, storage, jobsToday } = usage;

  // The contract only promises the cap is non-negative, and a cap of zero is a
  // real configuration — it is how generation gets switched off. Dividing by it
  // produced `width: "NaN%"`, which is invalid CSS the browser drops silently,
  // and an `aria-label` that read "NaN% of the synthesis budget is spent or
  // reserved" aloud. A disabled budget is fully consumed, so that is what it
  // reports.
  const share = (micros: number): number =>
    synthesis.capMicrodollars === 0 ? 1 : micros / synthesis.capMicrodollars;

  // Reservations can exceed the cap — only `availableMicrodollars` is floored
  // at zero, and an over-cap reservation is a state the accounting permits.
  // The bar segments and the label are clamped from one value rather than
  // separately, which is what let the bar sit at 100% while the label announced
  // 120%.
  const consumedShare = Math.min(1, share(synthesis.consumedMicrodollars));
  const reservedShare = Math.min(
    1 - consumedShare,
    share(synthesis.reservedMicrodollars),
  );
  const usedShare = consumedShare + reservedShare;

  return (
    <Card>
      <CardHeader>
        <CardTitle>This month</CardTitle>
        <CardDescription>
          {usage.period} · {formatMicrodollars(synthesis.capMicrodollars)}{" "}
          shared with everyone on the allowlist
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div
            className="bg-muted flex h-2 overflow-hidden rounded-full"
            role="img"
            aria-label={`${Math.round(usedShare * 100)}% of the synthesis budget is spent or reserved`}
          >
            <div
              className="bg-primary"
              style={{ width: `${consumedShare * 100}%` }}
            />
            <div
              className="bg-primary/40"
              style={{ width: `${reservedShare * 100}%` }}
            />
          </div>
          <dl className="grid grid-cols-3 gap-2 text-xs">
            <div>
              <dt className="text-muted-foreground">Spent</dt>
              <dd className="font-medium">
                {formatMicrodollars(synthesis.consumedMicrodollars)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Reserved</dt>
              <dd className="font-medium">
                {formatMicrodollars(synthesis.reservedMicrodollars)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Available</dt>
              <dd className="font-medium">
                {formatMicrodollars(synthesis.availableMicrodollars)}
              </dd>
            </div>
          </dl>
        </div>

        <dl className="space-y-1 text-xs">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Storage (shared)</dt>
            <dd>
              {formatBytes(storage.usedBytes)} of{" "}
              {formatBytes(storage.quotaBytes)}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Jobs today</dt>
            <dd>
              {jobsToday.used} of {jobsToday.limit}
            </dd>
          </div>
        </dl>

        <Link href="/usage" className="text-xs underline underline-offset-4">
          Breakdown and cleanup
        </Link>
      </CardContent>
    </Card>
  );
};
