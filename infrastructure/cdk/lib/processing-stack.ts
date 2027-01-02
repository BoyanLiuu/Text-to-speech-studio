import { join } from "node:path";
import { Duration, Stack, type StackProps } from "aws-cdk-lib";
import { Rule, Schedule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import {
  NodejsFunction,
  OutputFormat,
  type BundlingOptions,
} from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { Bucket } from "aws-cdk-lib/aws-s3";
import { Queue, QueueEncryption } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { resourceName } from "./naming.ts";

/**
 * The queue that carries stage ids to whatever synthesizes them.
 *
 * Locally there is no queue: the worker polls with `FOR UPDATE SKIP LOCKED`,
 * which is the same conditional claim §3 asks for. This is the dispatcher that
 * replaces the polling at M09 — the claim does not change, only what decides
 * when a worker looks.
 *
 * Queue names ARE spelled out, unlike the bucket's. They are unique per account
 * and region rather than globally, so there is no uniqueness problem to solve and
 * a readable name is worth having in a console that holds several projects.
 */
/**
 * How every function in this stack is bundled.
 *
 * Shared rather than repeated, and `format` is why. `packages/server` uses
 * `import.meta`, which CommonJS turns into a build warning and then a runtime
 * `undefined` surfacing somewhere unrelated — so a third function that omitted
 * this would reintroduce that silently. One object means the setting cannot be
 * forgotten, only changed.
 *
 * `@aws-sdk/*` is external because the Node 22 runtime ships it; bundling it
 * would add megabytes per deploy for code already on the host.
 */
const BUNDLING: BundlingOptions = {
  externalModules: ["@aws-sdk/*"],
  minify: true,
  sourceMap: true,
  format: OutputFormat.ESM,
};

export type ProcessingStackProps = StackProps & {
  /** Where the worker writes its bytes. Its name becomes `ASSET_BUCKET`. */
  readonly assets: Bucket;
};

export class ProcessingStack extends Stack {
  public readonly generation: Queue;
  public readonly generationDeadLetter: Queue;
  public readonly worker: NodejsFunction;
  public readonly sweep: NodejsFunction;

  constructor(scope: Construct, id: string, props: ProcessingStackProps) {
    super(scope, id, props);

    /**
     * The dead-letter queue, declared first because the main queue points at it.
     *
     * §5: "DLQs retained, no automatic redrive or elaborate retry schedules…
     * explicit DLQ procedure verifies attempts before any replay". So this is a
     * place messages *stop*, and replaying one is a human decision — a message
     * here may describe a stage whose provider call was already made and billed,
     * and redriving it blindly is how the same text gets synthesized twice.
     *
     * Fourteen days, the maximum: a message that reaches here needs
     * investigation, and the investigation may not happen the same week.
     */
    this.generationDeadLetter = new Queue(this, "GenerationDeadLetter", {
      queueName: resourceName("generation-dlq"),
      retentionPeriod: Duration.days(14),
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    this.generation = new Queue(this, "Generation", {
      queueName: resourceName("generation"),
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,

      /**
       * Long enough for the longest synthesis a message can start.
       *
       * Visibility timeout is how long a consumer has before SQS hands the same
       * message to somebody else. Too short and a slow stage is delivered twice —
       * which the attempt guard rejects, so the second worker's output is
       * discarded *after* it was produced and, at M10, paid for.
       *
       * Fifteen minutes is the Lambda ceiling and therefore the most a consumer
       * can take. The real protection is not this number: it is the conditional
       * claim, which makes a duplicate delivery harmless rather than merely
       * unlikely.
       */
      visibilityTimeout: Duration.minutes(15),

      /**
       * Three attempts, then it stops.
       *
       * §5 forbids "elaborate retry schedules", and the reason is sharper than
       * tidiness: every redelivery of a generation message is a chance to pay a
       * provider again for work that may already be done. Three is enough to
       * ride out a transient fault and few enough that a systematic one surfaces
       * in the dead-letter queue rather than in a bill.
       */
      deadLetterQueue: {
        queue: this.generationDeadLetter,
        maxReceiveCount: 3,
      },
    });

    /**
     * The worker that drains the queue.
     *
     * **One stage per invocation, by batch size, not by code.** `batchSize: 1`
     * is what makes the function's timeout mean something: the handler claims
     * once per record, so a batch of ten would be ten provider calls against one
     * fifteen-minute ceiling — and a timeout partway through abandons the claim
     * it was holding rather than failing it. One record, one claim, one bounded
     * piece of work.
     *
     * `reportBatchItemFailures` because the handler returns
     * `batchItemFailures`. Without it Lambda ignores that response and
     * redelivers the whole batch on any throw, which with a batch of one is the
     * same thing — but the pair has to agree, and the day somebody raises the
     * batch size is the day silence here re-runs work that succeeded.
     *
     * ### Which variables are here, and which are not
     *
     * The non-secret ones, because CDK can wire them from the resources
     * themselves and a value the template already contains is not a secret. The
     * two that carry credentials — `DATABASE_URL` and `ASSET_URL_SECRET` — are
     * set by hand after deployment: a template is stored, versioned and readable
     * by anyone with stack access, and a password in one is a password in all of
     * those places.
     *
     * **`AWS_REGION` is deliberately absent.** Lambda reserves it and supplies it
     * to every invocation; setting it is rejected at deploy time. The server's
     * env schema reads it and gets it for free.
     *
     * **`ASSET_ROOT` is `/tmp` and will never be written to.** It is required
     * unconditionally — checkpoint 1 chose that so a deployment typo could not
     * silently fall back to a container disk — and a Lambda using S3 still has to
     * satisfy it. `/tmp` is the only writable path there, so it is the honest
     * value for a setting this process does not use.
     */
    this.worker = new NodejsFunction(this, "GenerationWorker", {
      functionName: resourceName("generation-worker"),
      /**
       * Resolved from this file, not from the working directory.
       *
       * CDK resolves a relative `entry` against the process's cwd, so
       * `../../packages/server/...` is only correct when synth happens to run
       * inside this package — which `pnpm cdk:synth` does and CI might not. The
       * failure is a bundler error about a missing file, which reads as a broken
       * handler rather than a broken path.
       */
      entry: join(
        import.meta.dirname,
        "../../../packages/server/src/generation/handler.ts",
      ),
      handler: "handler",
      runtime: Runtime.NODEJS_22_X,
      // arm64 is cheaper per millisecond and this workload is not latency
      // sensitive. Nothing here is native, so there is no binary to match.
      architecture: Architecture.ARM_64,
      /**
       * Matching the queue's visibility timeout exactly.
       *
       * If the function could run longer than the message stays invisible, SQS
       * hands the same message to a second worker while the first is still
       * working — and at M10 that is a second paid provider call for work in
       * progress. The conditional claim makes the outcome harmless; the
       * duplicate call is not.
       */
      timeout: Duration.minutes(15),
      memorySize: 1024,
      environment: {
        ASSET_BUCKET: props.assets.bucketName,
        ASSET_ROOT: "/tmp",
      },
      /**
       * Three at once, matching the application's own global limit.
       *
       * Each invocation builds a `PrismaClient` against a pooler that allows
       * **15 clients across every app in this workspace** — `paste` and `nexdo`
       * draw on the same allowance. The app already caps concurrent jobs at
       * three, but nothing enforced that here, so a retry storm could open
       * connections until somebody else's project failed with
       * `EMAXCONNSESSION` — which reads like a connection leak and is not one.
       *
       * Infrastructure bounding what the application also bounds is not
       * belt-and-braces: the application's limit protects the budget, and this
       * one protects a shared resource the application knows nothing about.
       */
      reservedConcurrentExecutions: 3,
      /**
       * An explicit log group, not `logRetention`.
       *
       * That option is deprecated, and not cosmetically: it worked by deploying
       * a custom resource — a second Lambda whose job was to call
       * `PutRetentionPolicy` on the first one's log group — which meant extra
       * IAM, an extra function, and a retention setting applied after the fact.
       * A declared group is the resource itself.
       *
       * Seven days, per §D047: the application owns "minimal structured logs
       * (proposed seven-day retention)". Long enough to investigate a
       * dead-letter message, short enough that logs are neither a storage bill
       * nor a growing pile of text somebody wrote.
       */
      logGroup: new LogGroup(this, "GenerationWorkerLogs", {
        logGroupName: `/aws/lambda/${resourceName("generation-worker")}`,
        retention: RetentionDays.ONE_WEEK,
      }),
      // Bundled with the local esbuild. CDK falls back to Docker when none is
      // installed, and Docker is not available here — which is why `esbuild` is a
      // dev dependency and in `allowBuilds`.
      bundling: BUNDLING,
    });

    /**
     * The queue drives the function, rather than the function polling it.
     *
     * This is the event source mapping, and it is the thing an emergency
     * procedure has to name once this exists: stopping the worker stops being
     * `pkill -f scripts/worker.ts` and becomes disabling this mapping. A
     * stale stop command in an emergency procedure is worse than none.
     */
    this.worker.addEventSource(
      new SqsEventSource(this.generation, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );

    /**
     * The scheduled tick, and it is not housekeeping.
     *
     * Two jobs: reclaim stages whose worker went silent, and wake a worker if
     * anything is waiting to be claimed. The second is what makes the queue's
     * design safe — a publish that never lands leaves a PENDING stage nobody was
     * told about, and an outbox, the proper answer, was deferred by F001 until
     * there was something to publish to. Without this, a lost message costs the
     * job instead of a minute.
     *
     * Small and short: it runs three queries and may send one message. A minute
     * is the shortest `Schedule.rate` worth having and matches the local
     * worker's own sweep interval, so a dead worker is recovered on the same
     * timescale whether it was a laptop process or a function.
     */
    this.sweep = new NodejsFunction(this, "GenerationSweep", {
      functionName: resourceName("generation-sweep"),
      entry: join(
        import.meta.dirname,
        "../../../packages/server/src/generation/sweep.ts",
      ),
      handler: "handler",
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(30),
      memorySize: 512,
      /**
       * One at a time, always.
       *
       * Two sweeps running together would both reclaim and both nudge — the
       * reclaim is idempotent under its `updateMany` predicate, but the second
       * nudge is a message for a worker that will claim nothing. More to the
       * point, each sweep holds a database connection from an allowance shared
       * with every other app in this workspace.
       */
      reservedConcurrentExecutions: 1,
      environment: { ASSET_ROOT: "/tmp" },
      logGroup: new LogGroup(this, "GenerationSweepLogs", {
        logGroupName: `/aws/lambda/${resourceName("generation-sweep")}`,
        retention: RetentionDays.ONE_WEEK,
      }),
      bundling: BUNDLING,
    });

    /**
     * It publishes, so it needs send rights — and only those.
     *
     * Not the `generation` managed policy the worker carries: that grants Polly
     * and object writes, and this function synthesizes nothing. §10 separates
     * permissions by what runs, and a sweep that could call a paid provider
     * would be the clearest possible violation of it.
     */
    this.generation.grantSendMessages(this.sweep);
    this.sweep.addEnvironment("GENERATION_QUEUE_URL", this.generation.queueUrl);

    new Rule(this, "GenerationSweepSchedule", {
      ruleName: resourceName("generation-sweep"),
      schedule: Schedule.rate(Duration.minutes(1)),
      targets: [new LambdaFunction(this.sweep)],
    });
  }
}
