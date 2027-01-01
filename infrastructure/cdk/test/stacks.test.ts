import { App, Tags } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { CostStack } from "../lib/cost-stack.ts";
import { IamStack } from "../lib/iam-stack.ts";
import { PROJECT, projectTags, stackName } from "../lib/naming.ts";
import { ProcessingStack } from "../lib/processing-stack.ts";
import { StorageStack } from "../lib/storage-stack.ts";

/**
 * What the templates must say, asserted where it can be checked.
 *
 * Gate 2 approves a synthesised template rather than a dry run against an
 * account — nothing will have proved CloudFormation *accepts* these until M09 —
 * so the assertions carry more weight than usual. They are written against the
 * properties the design states in prose, because a template is the only place
 * "no public access" is a fact rather than an intention.
 *
 * The most important one is **negative**: the web runtime may not call Polly. An
 * absent grant has nothing to read in a policy, so it is asserted explicitly
 * over the whole document — adding `polly:*` there later fails here.
 */

let storage: Template;
let processing: Template;
let iam: Template;
let cost: Template;

beforeAll(() => {
  const app = new App();
  const storageStack = new StorageStack(app, stackName("Storage"), {
    webOrigin: "https://readalong.test",
  });
  const processingStack = new ProcessingStack(app, stackName("Processing"), {
    assets: storageStack.assets,
  });
  const iamStack = new IamStack(app, stackName("Iam"), {
    assets: storageStack.assets,
    generation: processingStack.generation,
  });
  const costStack = new CostStack(app, stackName("Cost"), {
    alertEmail: "alerts@readalong.test",
  });
  for (const [key, value] of Object.entries(projectTags("test"))) {
    Tags.of(app).add(key, value);
  }

  storage = Template.fromStack(storageStack);
  processing = Template.fromStack(processingStack);
  iam = Template.fromStack(iamStack);
  cost = Template.fromStack(costStack);
});

describe("the asset bucket", () => {
  it("is private, encrypted and HTTPS-only", () => {
    // §4: "No public access, SSE-S3, HTTPS". Three separate properties, and the
    // first is four booleans rather than one — a bucket with three of them set
    // is public.
    storage.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
        ],
      },
      OwnershipControls: {
        Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }],
      },
    });

    // `enforceSSL` is a bucket *policy*, not a bucket property — it denies
    // requests where `aws:SecureTransport` is false. Asserted separately because
    // looking only at the bucket would miss it entirely.
    storage.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: "Deny",
            Condition: { Bool: { "aws:SecureTransport": "false" } },
          }),
        ]),
      }),
    });
  });

  it("has no name of its own, so CloudFormation generates a prefixed one", () => {
    // S3 names are globally unique and the usual fix is to append the account
    // id — forbidden to hardcode, impossible to look up offline. CloudFormation
    // generates `{stackName}-{logicalId}-{random}`, so the stack name carries
    // the project prefix and uniqueness comes free.
    const buckets = storage.findResources("AWS::S3::Bucket");
    for (const bucket of Object.values(buckets)) {
      expect(bucket.Properties?.BucketName).toBeUndefined();
    }
  });

  it("survives the stack being destroyed", () => {
    // RETAIN, deliberately: these objects are the product, and the database's
    // quota accounting would describe bytes that no longer existed.
    storage.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Retain" });
  });

  it("is not versioned", () => {
    // Tempting as a safety net and wrong: an asset is immutable once written, so
    // there are no versions to keep — and a delete leaving a delete marker would
    // hold bytes the storage quota has just been told are released.
    const buckets = storage.findResources("AWS::S3::Bucket");
    for (const bucket of Object.values(buckets)) {
      expect(bucket.Properties?.VersioningConfiguration).toBeUndefined();
    }
  });

  it("allows only reads from the browser, and not from anywhere", () => {
    // §10 asks for "restricted CORS". A bucket answering `*` is one whose signed
    // URLs can be read from wherever they leak to.
    storage.hasResourceProperties("AWS::S3::Bucket", {
      CorsConfiguration: {
        CorsRules: [
          Match.objectLike({
            AllowedMethods: ["GET", "HEAD"],
            AllowedOrigins: ["https://readalong.test"],
          }),
        ],
      },
    });
  });
});

describe("the generation queue", () => {
  it("is named for the project", () => {
    // Queue names are unique per account and region, not globally, so unlike the
    // bucket there is no uniqueness problem and a readable name is worth having.
    processing.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: `${PROJECT}-generation`,
    });
    processing.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: `${PROJECT}-generation-dlq`,
    });
  });

  it("stops after three attempts, into a dead-letter queue", () => {
    // §5 forbids "elaborate retry schedules", and the reason is sharper than
    // tidiness: every redelivery of a generation message is a chance to pay a
    // provider again for work that may already be done.
    processing.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: `${PROJECT}-generation`,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
  });

  it("keeps dead letters for the maximum fourteen days", () => {
    // A message here needs investigation, and the investigation may not happen
    // the same week.
    processing.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: `${PROJECT}-generation-dlq`,
      MessageRetentionPeriod: 1_209_600,
    });
  });

  it("encrypts both queues", () => {
    const queues = processing.findResources("AWS::SQS::Queue");
    expect(Object.keys(queues)).toHaveLength(2);
    for (const queue of Object.values(queues)) {
      expect(queue.Properties?.SqsManagedSseEnabled).toBe(true);
    }
  });
});

describe("permissions", () => {
  /** Every action any statement of a policy grants, flattened. */
  const actionsOf = (policyName: string): string[] => {
    const policies = iam.findResources("AWS::IAM::ManagedPolicy");
    const found = Object.values(policies).find(
      (policy) => policy.Properties?.ManagedPolicyName === policyName,
    );
    expect(found, `no policy named ${policyName}`).toBeDefined();

    const statements = (found?.Properties?.PolicyDocument?.Statement ?? []) as {
      Action?: string | string[];
    }[];
    return statements.flatMap((statement) =>
      typeof statement.Action === "string"
        ? [statement.Action]
        : (statement.Action ?? []),
    );
  };

  it("gives the web runtime NO Polly permission of any kind", () => {
    /**
     * The assertion that protects the bill, and the reason these are asserted at
     * all.
     *
     * §10: the web runtime "sends SQS and signs authorized reads, **no Polly**".
     * An absent grant is invisible when reading a policy for what it allows, so
     * it is checked over the whole document rather than left to a reviewer to
     * notice is missing.
     */
    const actions = actionsOf(`${PROJECT}-web-runtime`);

    expect(actions.some((action) => action.startsWith("polly:"))).toBe(false);
    // And it still does what it is for, so this cannot pass by the policy being
    // empty.
    expect(actions).toContain("sqs:SendMessage");
    expect(actions).toContain("s3:GetObject");
  });

  it("gives the web runtime no way to write or delete objects", () => {
    // It never stores anything. The worker does, server-side, with its own
    // credentials.
    const actions = actionsOf(`${PROJECT}-web-runtime`);
    expect(actions).not.toContain("s3:PutObject");
    expect(actions).not.toContain("s3:DeleteObject");
  });

  it("lets only the generation policy start synthesis", () => {
    // The one principal allowed to spend money.
    expect(actionsOf(`${PROJECT}-generation`)).toContain(
      "polly:StartSpeechSynthesisTask",
    );

    for (const other of ["web-runtime", "reconciliation", "maintenance"]) {
      expect(
        actionsOf(`${PROJECT}-${other}`),
        `${other} must not start synthesis`,
      ).not.toContain("polly:StartSpeechSynthesisTask");
    }
  });

  it("lets reconciliation read task status but never start one", () => {
    // §3 forbids a "blind repeat" of an ambiguous attempt, and a principal that
    // cannot start a task cannot repeat one.
    const actions = actionsOf(`${PROJECT}-reconciliation`);
    expect(actions).toContain("polly:GetSpeechSynthesisTask");
    expect(actions).not.toContain("polly:SynthesizeSpeech");
  });

  it("gives maintenance no synthesis at all", () => {
    // A scheduled job that can spend money unattended is the worst shape a cost
    // bug can take.
    const actions = actionsOf(`${PROJECT}-maintenance`);
    expect(actions.some((action) => action.startsWith("polly:"))).toBe(false);
  });

  it("confines generation's writes to the incoming prefix", () => {
    // §4 keys incoming objects by job/stage/attempt precisely so an unvalidated
    // asset cannot be written where a validated one lives.
    iam.hasResourceProperties("AWS::IAM::ManagedPolicy", {
      ManagedPolicyName: `${PROJECT}-generation`,
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "s3:PutObject",
            Resource: Match.objectLike({
              "Fn::Join": Match.arrayWith([
                Match.arrayWith([Match.stringLikeRegexp("/incoming/\\*")]),
              ]),
            }),
          }),
        ]),
      }),
    });
  });
});

describe("tagging", () => {
  it("tags every taggable resource with the project", () => {
    // Naming splits resources in a console; only tags split a bill. Asserted on
    // the queues because S3 bucket tags render differently and the point is that
    // the app-level tag reaches resources at all.
    processing.hasResourceProperties("AWS::SQS::Queue", {
      Tags: Match.arrayWith([{ Key: "Project", Value: PROJECT }]),
    });
  });
});

describe("CostStack", () => {
  /**
   * Two budgets, and the difference between them is the point.
   *
   * The tripwire asks whether the account has been charged *at all*; the monthly
   * budget asks how much of the expected month is gone. Asserting both limits
   * guards the mistake of collapsing them into one — a 1% threshold on $10 is ten
   * cents, a hundred times the tripwire, and lowering the budget to catch the
   * first cent would alert on every deliberate synthesis.
   */
  it("sets a $10 ceiling and a one-cent tripwire", () => {
    cost.resourceCountIs("AWS::Budgets::Budget", 2);

    cost.hasResourceProperties("AWS::Budgets::Budget", {
      Budget: {
        BudgetName: `${PROJECT}-monthly-budget`,
        BudgetType: "COST",
        TimeUnit: "MONTHLY",
        BudgetLimit: { Amount: 10, Unit: "USD" },
      },
    });

    cost.hasResourceProperties("AWS::Budgets::Budget", {
      Budget: {
        BudgetName: `${PROJECT}-zero-spend-tripwire`,
        BudgetLimit: { Amount: 0.01, Unit: "USD" },
      },
    });
  });

  /**
   * The forecast is the only notification that can arrive before the money is
   * spent — the three actuals all report something that already happened. A
   * budget with actuals alone is asserted here as insufficient, because that is
   * the version somebody writes when trimming.
   */
  it("warns ahead of the ceiling, not only at it", () => {
    cost.hasResourceProperties("AWS::Budgets::Budget", {
      Budget: { BudgetName: `${PROJECT}-monthly-budget` },
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({
          Notification: {
            NotificationType: "FORECASTED",
            ComparisonOperator: "GREATER_THAN",
            Threshold: 100,
            ThresholdType: "PERCENTAGE",
          },
        }),
      ]),
    });

    for (const threshold of [50, 80, 100]) {
      cost.hasResourceProperties("AWS::Budgets::Budget", {
        Budget: { BudgetName: `${PROJECT}-monthly-budget` },
        NotificationsWithSubscribers: Match.arrayWith([
          Match.objectLike({
            Notification: { NotificationType: "ACTUAL", Threshold: threshold },
          }),
        ]),
      });
    }
  });

  /**
   * Absolute impact, not percentage.
   *
   * An account whose baseline is pennies makes percentages meaningless: a normal
   * two-cent day doubling is a 100% anomaly and nothing at all. This asserts the
   * dimension key rather than only that a threshold exists, because
   * `..._PERCENTAGE` would satisfy the looser check and be useless here.
   */
  it("alerts on dollars of anomaly impact", () => {
    cost.hasResourceProperties("AWS::CE::AnomalyMonitor", {
      MonitorType: "DIMENSIONAL",
      MonitorDimension: "SERVICE",
    });

    cost.hasResourceProperties("AWS::CE::AnomalySubscription", {
      Frequency: "DAILY",
      ThresholdExpression: Match.stringLikeRegexp(
        "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
      ),
    });
  });

  /**
   * The deprecated field stays absent.
   *
   * `Threshold` and `ThresholdExpression` are mutually exclusive and the scalar
   * is deprecated. Asserted negatively because "we used the current field" is
   * invisible when reading a template for what it contains.
   */
  it("does not use the deprecated scalar threshold", () => {
    const subscriptions = cost.findResources("AWS::CE::AnomalySubscription");
    for (const subscription of Object.values(subscriptions)) {
      expect(subscription.Properties).not.toHaveProperty("Threshold");
    }
  });

  /**
   * No SNS topic, which F003 decided deliberately: Budgets and anomaly
   * subscriptions email directly, and a topic would be a resource to manage and
   * a subscription to confirm for nothing. Asserted so that "simplify this with
   * a topic" has to argue with a test.
   */
  it("notifies by email with no topic in between", () => {
    cost.resourceCountIs("AWS::SNS::Topic", 0);

    cost.hasResourceProperties("AWS::CE::AnomalySubscription", {
      Subscribers: [{ Type: "EMAIL", Address: "alerts@readalong.test" }],
    });
  });
});

describe("the generation worker", () => {
  /**
   * One record per invocation, and the two settings that make that true.
   *
   * `batchSize: 1` is what gives the function's timeout meaning — the handler
   * claims once per record, so a batch of ten is ten provider calls against one
   * fifteen-minute ceiling, and a timeout partway through abandons a claim
   * rather than failing it.
   */
  it("takes one message at a time and reports failures per message", () => {
    processing.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      FunctionResponseTypes: ["ReportBatchItemFailures"],
    });
  });

  /**
   * The function may not outlive the message's invisibility.
   *
   * If it could, SQS hands the same message to a second worker while the first
   * is still working — and at M10 that is a second paid provider call for work
   * in progress. Asserted as a pair, because the bug is a *relationship* between
   * two numbers and either one alone looks reasonable.
   */
  it("cannot run longer than the message stays invisible", () => {
    const functions = processing.findResources("AWS::Lambda::Function");
    const timeouts = Object.values(functions).map(
      (fn) => fn.Properties.Timeout as number,
    );
    const queues = processing.findResources("AWS::SQS::Queue");
    const visibility = Object.values(queues)
      .map((queue) => queue.Properties.VisibilityTimeout as number | undefined)
      .filter((value): value is number => value !== undefined);

    expect(timeouts).not.toHaveLength(0);
    expect(visibility).not.toHaveLength(0);
    for (const timeout of timeouts) {
      expect(timeout).toBeLessThanOrEqual(Math.min(...visibility));
    }
  });

  /**
   * Bounded concurrency, matching the application's own limit.
   *
   * Each invocation opens a connection to a pooler allowing fifteen clients
   * across every app in this workspace. The application caps concurrent jobs at
   * three; this makes the infrastructure cap them too, so a retry storm cannot
   * exhaust an allowance that other projects are drawing on.
   */
  it("runs no more than three at once", () => {
    processing.hasResourceProperties("AWS::Lambda::Function", {
      ReservedConcurrentExecutions: 3,
    });
  });

  /**
   * Non-secret variables only, asserted by naming what must be absent.
   *
   * `DATABASE_URL` and `ASSET_URL_SECRET` carry credentials and are set by hand
   * after deployment; a template is stored, versioned and readable by anyone
   * with stack access. `AWS_REGION` is reserved by Lambda and rejected at deploy
   * time if set — the absence is a requirement, not a preference.
   */
  it("carries no credentials and does not set a reserved variable", () => {
    /**
     * Asserted as a rule over every function, not as an inventory of one.
     *
     * The first version listed the exact keys the worker had. It passed until
     * the sweep arrived carrying different ones, and then failed while nothing
     * was wrong. What must hold is narrower and permanent: no variable that
     * names a credential, and never `AWS_REGION`.
     */
    const forbidden = ["DATABASE_URL", "ASSET_URL_SECRET", "AWS_REGION"];
    const functions = processing.findResources("AWS::Lambda::Function");

    expect(Object.keys(functions)).not.toHaveLength(0);
    for (const fn of Object.values(functions)) {
      const variables = (fn.Properties.Environment?.Variables ?? {}) as Record<
        string,
        unknown
      >;
      for (const name of forbidden) {
        expect(
          Object.keys(variables),
          `${name} must never be in a template`,
        ).not.toContain(name);
      }
    }
  });

  /** Seven days (§D047), on a declared group rather than the deprecated option. */
  it("keeps logs for a week", () => {
    processing.hasResourceProperties("AWS::Logs::LogGroup", {
      RetentionInDays: 7,
    });
  });
});

describe("the scheduled sweep", () => {
  it("runs every minute", () => {
    // Matching the local worker's own sweep interval, so a dead worker is
    // recovered on the same timescale either way.
    processing.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "rate(1 minute)",
      State: "ENABLED",
    });
  });

  it("runs one at a time", () => {
    // Two sweeps together both nudge, and the second message wakes a worker
    // that claims nothing — and each holds a connection from an allowance
    // shared with every other app in this workspace.
    processing.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: `${PROJECT}-generation-sweep`,
      ReservedConcurrentExecutions: 1,
    });
  });

  /**
   * The assertion that matters most here, and it is negative.
   *
   * The sweep sends a message and nothing else. It must not be able to call
   * Polly — §10 separates permissions by what runs, and a function on a
   * one-minute timer holding a paid provider grant is the worst shape that
   * separation exists to prevent. Asserted over every policy attached to its
   * role rather than over one document, because a grant added anywhere would do.
   */
  it("can send a message and cannot call a provider", () => {
    const policies = processing.findResources("AWS::IAM::Policy");
    const sweepPolicies = Object.values(policies).filter((policy) =>
      JSON.stringify(policy).includes("GenerationSweep"),
    );

    expect(sweepPolicies).not.toHaveLength(0);
    const document = JSON.stringify(sweepPolicies);
    expect(document).toContain("sqs:SendMessage");
    expect(document).not.toContain("polly:");
    expect(document).not.toContain("s3:PutObject");
  });
});
