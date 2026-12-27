import { Stack, type StackProps } from "aws-cdk-lib";
import { Effect, ManagedPolicy, PolicyStatement } from "aws-cdk-lib/aws-iam";
import type { Bucket } from "aws-cdk-lib/aws-s3";
import type { Queue } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { resourceName } from "./naming.ts";

export type IamStackProps = StackProps & {
  readonly assets: Bucket;
  readonly generation: Queue;
};

/**
 * Four sets of permissions, one per thing that runs. §10 separates them:
 * "web runtime role sends SQS and signs authorized reads, **no Polly**;
 * generation role paid Polly + incoming storage; reconciliation role task status
 * and validation/promotion; maintenance scoped cleanup/dispatch".
 *
 * ### Policies, not roles
 *
 * A role needs a principal, and the principals here are not knowable offline:
 * the web runtime is assumed through Vercel's OIDC provider, whose ARN contains
 * the account id — forbidden to hardcode and impossible to look up without
 * `cdk synth` contacting AWS, which M07 must not do.
 *
 * Policy documents need no principal, and they are the part worth reviewing
 * anyway: Gate 2 is asked to approve what each component may do, and that is a
 * statement list. M09 attaches them to the roles it creates.
 *
 * ### The assertion that matters is negative
 *
 * "The web runtime role has no Polly permission" is the one that protects the
 * bill, and it is invisible in prose — a policy is read for what it grants, and
 * an absent grant has nothing to read. The test asserts it explicitly, over the
 * whole document, so adding `polly:*` here later fails loudly.
 */
export class IamStack extends Stack {
  public readonly webRuntime: ManagedPolicy;
  public readonly generation: ManagedPolicy;
  public readonly reconciliation: ManagedPolicy;
  public readonly maintenance: ManagedPolicy;

  constructor(scope: Construct, id: string, props: IamStackProps) {
    super(scope, id, props);

    const { assets, generation } = props;
    const objects = `${assets.bucketArn}/*`;

    /**
     * The web server: ask for work, and sign reads of finished work.
     *
     * `s3:GetObject` is here because a presigned URL carries the *signer's*
     * permissions — a signature from a principal that may not read the object
     * produces a URL that fails when redeemed. Signing itself is local
     * arithmetic and needs no permission at all, which is the part that reads as
     * surprising.
     *
     * No Polly, no write to the bucket, no delete. The web server never
     * synthesizes and never stores.
     */
    this.webRuntime = new ManagedPolicy(this, "WebRuntime", {
      managedPolicyName: resourceName("web-runtime"),
      description:
        "Next.js runtime: enqueue generation, sign reads. No synthesis.",
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["sqs:SendMessage"],
          resources: [generation.queueArn],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["s3:GetObject"],
          resources: [objects],
        }),
      ],
    });

    /**
     * The only principal allowed to spend money.
     *
     * Both Polly calls, because §3 uses the synchronous path for short input and
     * the asynchronous task above a threshold — and writes to the **incoming**
     * prefix only, never the permanent one. §4 keys incoming objects by
     * job/stage/attempt precisely so that an unvalidated asset cannot be written
     * where a validated one lives.
     */
    this.generation = new ManagedPolicy(this, "Generation", {
      managedPolicyName: resourceName("generation"),
      description: "Synthesis: paid Polly calls and writes to incoming/.",
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["polly:SynthesizeSpeech", "polly:StartSpeechSynthesisTask"],
          resources: ["*"],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["s3:PutObject"],
          resources: [`${assets.bucketArn}/incoming/*`],
        }),
      ],
    });

    /**
     * Reconciliation: find out what happened, then promote or discard.
     *
     * `GetSpeechSynthesisTask` only — it asks Polly what became of a task and
     * never starts one. That separation is what stops a reconciliation bug from
     * paying for synthesis: §3 forbids a "blind repeat" of an ambiguous attempt,
     * and a principal that cannot start a task cannot repeat one.
     *
     * It may delete from `incoming/` because §3 removes the temporary output
     * "only after safe confirmation", and it is the thing doing the confirming.
     */
    this.reconciliation = new ManagedPolicy(this, "Reconciliation", {
      managedPolicyName: resourceName("reconciliation"),
      description:
        "Validate provider output and promote it. Reads task status, never starts one.",
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["polly:GetSpeechSynthesisTask"],
          resources: ["*"],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["s3:GetObject", "s3:PutObject"],
          resources: [objects],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["s3:DeleteObject"],
          resources: [`${assets.bucketArn}/incoming/*`],
        }),
      ],
    });

    /**
     * Maintenance: the scheduled sweep, and nothing it does not need.
     *
     * It deletes confirmed-removable objects and re-dispatches outbox entries
     * whose publish never landed (§5). No Polly of any kind — a maintenance
     * process that could synthesize is a scheduled job that can spend money
     * unattended, which is the worst shape a cost bug can take.
     */
    this.maintenance = new ManagedPolicy(this, "Maintenance", {
      managedPolicyName: resourceName("maintenance"),
      description:
        "Scheduled sweep: dispatch pending outbox entries and delete confirmed removals.",
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["sqs:SendMessage"],
          resources: [generation.queueArn],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["s3:DeleteObject"],
          resources: [objects],
        }),
      ],
    });
  }
}
