import { Duration, Stack, type StackProps } from "aws-cdk-lib";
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
export class ProcessingStack extends Stack {
  public readonly generation: Queue;
  public readonly generationDeadLetter: Queue;

  constructor(scope: Construct, id: string, props: StackProps) {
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
  }
}
