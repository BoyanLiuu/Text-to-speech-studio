import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { z } from "zod";

/**
 * Telling a worker there is something to do.
 *
 * ### The message is a nudge, not the work
 *
 * It carries a job id and nothing else, and the handler ignores the contents:
 * `runOneStage` calls `claimStage()`, which takes **whatever PENDING stage
 * exists** under `FOR UPDATE SKIP LOCKED`. The database stays the single source
 * of what needs doing, and the queue only says "look now".
 *
 * That is what makes the obvious failures harmless. A message delivered twice
 * wakes two workers and one of them claims nothing. A message for a job whose
 * stages are already done wakes a worker that finds nothing. A message arriving
 * before the transaction is visible wakes a worker a moment early, and the next
 * nudge or the sweep catches it.
 *
 * ### Published after the commit, and the gap is real
 *
 * Sending inside the transaction would publish work that a rollback then
 * un-creates — a message naming a job that does not exist. So it is sent after,
 * which leaves a window: the process can commit and die before publishing, and
 * the stage then sits PENDING with nobody woken.
 *
 * **An outbox is the proper answer and does not exist** — F001 records it as
 * deliberately deferred until there was something to publish to, which is now.
 * Until it arrives, the scheduled sweep is what closes this: it claims PENDING
 * work on a timer regardless of whether any message was ever sent, which turns a
 * lost publish into a delay rather than a stranding. That is the whole reason the
 * sweep is not optional.
 *
 * ### Absent configuration means local polling
 *
 * `GENERATION_QUEUE_URL` unset is the development and test case: the worker loop
 * polls `claimStage()` directly and no message is needed. Publishing then is a
 * no-op rather than an error, because a missing queue in that world is correct.
 */

const environmentSchema = z.object({
  GENERATION_QUEUE_URL: z.url().optional(),
  AWS_REGION: z.string().min(1).optional(),
});

const parsed = environmentSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(
    `Generation queue environment is not usable:\n${parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n")}`,
  );
}

const queueEnv = parsed.data;

export type GenerationQueue = {
  /**
   * Wake a worker.
   *
   * `jobId` is **optional and is only ever a trace**, never an instruction — the
   * handler ignores the body entirely. The scheduled sweep has no job to name,
   * and passing a stand-in like `"sweep"` would put a value in the message that
   * looks like a job id and matches no job. Omitted is truthful; invented is not.
   *
   * Resolves whether or not a message was sent; see the note on absence.
   */
  publish(jobId?: string): Promise<void>;
};

/**
 * A queue with its client supplied, which is what makes this testable.
 *
 * The same shape `createS3AssetStore` uses, and for the same two reasons: a
 * module-level client would start AWS credential resolution on the import path
 * of every test in this package, and a test can hand this a fake with a `send`
 * method rather than intercepting a module.
 */
export const createGenerationQueue = (input: {
  readonly client: SQSClient;
  readonly queueUrl: string;
}): GenerationQueue => ({
  async publish(jobId) {
    await input.client.send(
      new SendMessageCommand({
        QueueUrl: input.queueUrl,
        /**
         * JSON, not a bare id.
         *
         * A bare id is indistinguishable from any other string a queue might
         * carry, and the first time something else needs to be in the message
         * the format changes with no way to tell old from new. An object costs
         * nothing and is extensible without ambiguity.
         *
         * `undefined` disappears under `JSON.stringify`, so a nudge with no job
         * to name sends `{}` rather than a null field — absent rather than
         * empty, which is the difference between "there is no job id" and "the
         * job id is nothing".
         */
        MessageBody: JSON.stringify({ jobId }),
      }),
    );
  },
});

/** Publishes nothing, for the unconfigured case. See the note on absence. */
const silentQueue: GenerationQueue = { publish: () => Promise.resolve() };

let cached: GenerationQueue | null = null;

/**
 * The queue this process uses, decided once from configuration, built lazily for
 * the reason `storage/resolve.ts` explains at length.
 */
export const generationQueue = (): GenerationQueue => {
  if (cached !== null) return cached;

  const url = queueEnv.GENERATION_QUEUE_URL;
  if (url === undefined) {
    cached = silentQueue;
    return cached;
  }

  const region = queueEnv.AWS_REGION;
  if (region === undefined) {
    throw new Error("GENERATION_QUEUE_URL is set without AWS_REGION");
  }

  cached = createGenerationQueue({
    queueUrl: url,
    client: new SQSClient({ region }),
  });
  return cached;
};
