import type { StageReport } from "./worker.ts";

/**
 * The generation worker as a Lambda, with its work injected.
 *
 * Separate from `handler.ts` so that testing it does not import `worker.ts` —
 * which reaches `claim.ts`, `database/client.ts` and a `DATABASE_URL` this suite
 * has no business requiring. The same reason `createS3AssetStore` and
 * `createGenerationQueue` take their clients: the thing under test should not
 * drag a connection into a suite that never queries.
 *
 * Deliberately thin: the work is `runOneStage`, which M06 wrote and
 * `verify:db` covers against a real database. This adds the one thing a queue
 * needs and nothing else.
 *
 * ### The message is ignored, and that is the design
 *
 * `claimStage()` takes whatever PENDING stage exists under `FOR UPDATE SKIP
 * LOCKED`, so a record's body is a wake-up and not an instruction. Reading the
 * job id out of it and processing *that* job would make a duplicate delivery a
 * double execution — see `queue.ts`.
 *
 * It therefore does not parse the body at all. A malformed message is
 * indistinguishable from a well-formed one here, which is the correct amount of
 * trust to place in something whose contents do not matter.
 *
 * ### One stage per record, not one job
 *
 * A job is two stages and each is a separate provider call. Claiming once per
 * record keeps every invocation's duration bounded by one stage, which is what
 * the function timeout is set against — and leaves the second stage for the next
 * nudge or the sweep. Draining a whole job in one invocation would mean a
 * timeout mid-job, with the stage's claim abandoned rather than failed.
 */

/** The shape Lambda delivers. Typed here rather than depending on `aws-lambda`. */
export type SqsEvent = {
  readonly Records: readonly { readonly messageId: string }[];
};

/**
 * Failures are reported per message, not per batch.
 *
 * `batchItemFailures` is how a partial batch tells Lambda which records to
 * return to the queue. Without it, one record throwing redelivers **all** of
 * them — and since each record triggers a claim, that means re-running stages
 * that already succeeded. The name has to be exactly this for Lambda to read it.
 */
export type SqsBatchResponse = {
  readonly batchItemFailures: { readonly itemIdentifier: string }[];
};

/**
 * Whether a report means the stage should be retried by redelivering.
 *
 * **It never does**, and that is worth stating as code rather than leaving as an
 * absence. Every outcome `runOneStage` returns is already recorded in the
 * database: a failure has its stage marked FAILED with a diagnostic, a stale
 * claim has been handed back, `paused` means the kill switch is off and a retry
 * would be refused again. Redelivering any of them re-runs a decision that has
 * been made and, for a provider call that was already billed, pays twice.
 *
 * Only a *throw* — the database unreachable, the process killed — returns a
 * record to the queue, because only then is the outcome genuinely unknown.
 */
const shouldRedeliver = (report: StageReport): boolean => {
  switch (report.kind) {
    case "idle":
    case "paused":
    case "recorded":
    case "stale":
    case "failed":
      return false;
  }
};

export type RunOneStage = () => Promise<StageReport>;

export const makeHandler =
  (runOneStage: RunOneStage) =>
  async (event: SqsEvent): Promise<SqsBatchResponse> => {
    const failures: { itemIdentifier: string }[] = [];

    for (const record of event.Records) {
      try {
        const report = await runOneStage();
        if (shouldRedeliver(report)) {
          failures.push({ itemIdentifier: record.messageId });
        }
      } catch (error) {
        /**
         * Logged and returned to the queue, in that order.
         *
         * The throw is the only case where the outcome is unknown — a provider
         * call may have been made and billed before the process died. Redelivery
         * is still correct, because `claimStage` will not re-claim a stage that
         * has moved on and the sweep reclaims one that has not.
         *
         * The message, never the error object: a stack trace from the provider
         * path can carry the text being synthesized, and §8 keeps customer content
         * out of logs.
         */
        console.error(
          `[worker] stage failed: ${error instanceof Error ? error.message : "unknown"}`,
        );
        failures.push({ itemIdentifier: record.messageId });
      }
    }

    return { batchItemFailures: failures };
  };
