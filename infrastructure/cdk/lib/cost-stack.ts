import { Stack, type StackProps } from "aws-cdk-lib";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import { CfnAnomalyMonitor, CfnAnomalySubscription } from "aws-cdk-lib/aws-ce";
import type { Construct } from "constructs";
import { resourceName } from "./naming.ts";

/**
 * What tells you the account is costing money. **It is not what stops it.**
 *
 * F003 decided the shape: one monthly budget at $10 with tiered notifications, a
 * separate zero-spend tripwire, and an account-wide anomaly monitor — all
 * notifying by email directly, with no SNS topic to own and confirm.
 *
 * ### The limit, stated here because the code cannot imply it
 *
 * Budgets evaluates roughly three times a day over cost data that itself lags up
 * to a day, so **twenty-four hours of runaway spend can precede the first
 * email**. Nothing in this file prevents a charge. The application's quotas,
 * per-user and global concurrency limits, usage ledger and its generation and
 * delivery kill switches are the brake, which is why they were built first and
 * tested against a real database. The order to pull them in lives in the
 * operator's runbook, which is kept outside this repository.
 *
 * ### Why two budgets and not one with more thresholds
 *
 * They answer different questions. The $10 budget asks "how much of the expected
 * month has been used"; the tripwire asks "**has this account been charged at
 * all**", which before M10 should never be yes. One budget cannot express both,
 * because a 1% threshold on $10 is ten cents — a hundred times the tripwire — and
 * lowering the budget to catch the first cent would make every deliberate
 * synthesis an alert.
 *
 * ### Region
 *
 * AWS Budgets and Cost Explorer are global services. This stack is deliberately
 * left environment-agnostic like the others — pinning `env` is what makes synth
 * contact AWS — so **the region is supplied at deploy time**, and `us-east-1` is
 * the one to use. F003 records this as an item to verify against the account
 * rather than assert from memory: getting it wrong is a deploy failure, not a
 * silent gap, which is the safe direction for it to be wrong in.
 */

export type CostStackProps = StackProps & {
  /**
   * Where the alerts go.
   *
   * From context, never a literal: this repository is public, and a hardcoded
   * address would publish it. The same mechanism `webOrigin` uses.
   */
  readonly alertEmail: string;
};

/** The expected ceiling, in whole dollars. F003. */
const MONTHLY_BUDGET_USD = 10;

/**
 * The smallest amount Budgets will accept as a limit.
 *
 * A "zero spend" budget cannot be zero — the notification fires when actual
 * spend *exceeds* the limit, and nothing exceeds zero by a comparison Budgets
 * will evaluate. One cent is the conventional stand-in and is what the AWS
 * console's own zero-spend template uses.
 */
const TRIPWIRE_USD = 0.01;

/**
 * An anomaly worth an email, in dollars of absolute impact.
 *
 * Low, because the baseline is pennies: a $1 day in an account that normally
 * spends two cents is the signal, and a threshold tuned for a real workload
 * would never fire here.
 */
const ANOMALY_IMPACT_USD = 1;

export class CostStack extends Stack {
  constructor(scope: Construct, id: string, props: CostStackProps) {
    super(scope, id, props);

    /**
     * Who Budgets emails. The anomaly subscription names the same address with
     * its own spelling — `type` rather than `subscriptionType` — so the two
     * cannot share this. Trying to is a type error rather than a silent
     * mismatch, which is the good outcome, but it is worth saying so the
     * duplication further down does not read as carelessness.
     */
    const budgetSubscribers = [
      { subscriptionType: "EMAIL", address: props.alertEmail },
    ];

    /**
     * One notification, so the four below read as the table they are.
     *
     * The first version mapped three thresholds and `concat`ed the forecast,
     * which put the plumbing in front of the shape of the data — and spelled the
     * same four fields out twice across the two budgets.
     */
    const notify = (
      notificationType: "ACTUAL" | "FORECASTED",
      threshold: number,
    ) => ({
      notification: {
        notificationType,
        comparisonOperator: "GREATER_THAN",
        threshold,
        thresholdType: "PERCENTAGE",
      },
      subscribers: budgetSubscribers,
    });

    /**
     * Has anything been charged at all.
     *
     * The most useful alert in the window between M09 and M10, where the answer
     * should be no and any other answer is a surprise worth knowing about the
     * same day.
     */
    new CfnBudget(this, "ZeroSpendTripwire", {
      budget: {
        budgetName: resourceName("zero-spend-tripwire"),
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: TRIPWIRE_USD, unit: "USD" },
      },
      notificationsWithSubscribers: [notify("ACTUAL", 100)],
    });

    /**
     * The expected ceiling, with warnings before it.
     *
     * Four notifications on one budget rather than four budgets: Budgets allows
     * up to five each, so the tiering is free. The forecast is the only one that
     * can arrive *before* the money is spent, which is why it is here at all —
     * the three actuals are all reports of something that already happened.
     */
    new CfnBudget(this, "MonthlyBudget", {
      budget: {
        budgetName: resourceName("monthly-budget"),
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: MONTHLY_BUDGET_USD, unit: "USD" },
      },
      notificationsWithSubscribers: [
        notify("ACTUAL", 50),
        notify("ACTUAL", 80),
        notify("ACTUAL", 100),
        // The only one that can arrive before the money is spent.
        notify("FORECASTED", 100),
      ],
    });

    /**
     * Spend that changed *shape*, which a fixed ceiling cannot see.
     *
     * `DIMENSIONAL` over `SERVICE` rather than a custom monitor over this
     * project's resources: with one application in the account, "the account"
     * and "the project" are the same set, and a service dimension is what names
     * the culprit in the email. Cost Anomaly Detection is free.
     */
    const monitor = new CfnAnomalyMonitor(this, "ServiceAnomalyMonitor", {
      monitorName: resourceName("service-anomalies"),
      monitorType: "DIMENSIONAL",
      monitorDimension: "SERVICE",
    });

    new CfnAnomalySubscription(this, "AnomalyEmail", {
      subscriptionName: resourceName("anomaly-email"),
      frequency: "DAILY",
      monitorArnList: [monitor.ref],
      subscribers: [{ type: "EMAIL", address: props.alertEmail }],
      /**
       * `ThresholdExpression`, not `Threshold`.
       *
       * The scalar `Threshold` is deprecated — AWS treats it as shorthand for
       * this — and exactly one of the two may be given. Written the current way
       * so the template does not start life on a deprecated field.
       *
       * `ANOMALY_TOTAL_IMPACT_ABSOLUTE` is dollars of impact, as opposed to
       * `..._PERCENTAGE`, which is a change relative to the expected spend. An
       * account whose baseline is pennies makes percentages meaningless — a
       * normal two-cent day doubling is a 100% anomaly and nothing at all.
       */
      thresholdExpression: JSON.stringify({
        Dimensions: {
          Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
          MatchOptions: ["GREATER_THAN_OR_EQUAL"],
          Values: [String(ANOMALY_IMPACT_USD)],
        },
      }),
    });
  }
}
