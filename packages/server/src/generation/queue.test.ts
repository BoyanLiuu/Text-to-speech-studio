import type { SQSClient } from "@aws-sdk/client-sqs";
import { describe, expect, it } from "vitest";
import { createGenerationQueue, generationQueue } from "./queue.ts";

/**
 * Publishing a nudge.
 *
 * **What this can prove.** The message body's shape, and that an unconfigured
 * queue is silence rather than a failure. **What it cannot:** that SQS accepts
 * the call, or that anything is listening — no queue exists yet, and
 * `DEPLOYMENT_REVIEW.md` §3 is explicit that delivery, duplicates and visibility
 * timeouts are the first deploy's to find out.
 *
 * The client is injected, so there is nothing to intercept and the fake is four
 * lines.
 */

const fakeClient = () => {
  const sent: Record<string, unknown>[] = [];
  const client = {
    send: (command: { input: Record<string, unknown> }) => {
      sent.push(command.input);
      return Promise.resolve({});
    },
  };
  return { sent, client: client as unknown as SQSClient };
};

const QUEUE_URL = "https://sqs.us-east-1.amazonaws.com/000000000000/generation";

describe("createGenerationQueue", () => {
  it("sends the job id as a named field, not a bare string", async () => {
    // A bare id is indistinguishable from anything else a queue might carry, and
    // the first time a second field is needed the format changes with no way to
    // tell old messages from new.
    const { sent, client } = fakeClient();

    await createGenerationQueue({ client, queueUrl: QUEUE_URL }).publish(
      "job-123",
    );

    expect(sent).toHaveLength(1);
    expect(sent[0].QueueUrl).toBe(QUEUE_URL);
    expect(JSON.parse(String(sent[0].MessageBody))).toEqual({
      jobId: "job-123",
    });
  });

  it("sends an empty object when there is no job to name", async () => {
    // The scheduled sweep's case. `undefined` disappears under `JSON.stringify`,
    // so the body is `{}` — absent rather than an invented id like "sweep",
    // which would look like a job and match none.
    const { sent, client } = fakeClient();

    await createGenerationQueue({ client, queueUrl: QUEUE_URL }).publish();

    expect(JSON.parse(String(sent[0].MessageBody))).toEqual({});
  });

  it("carries no stage, attempt or text", async () => {
    /**
     * The assertion that keeps the message a nudge.
     *
     * `runOneStage` claims whatever PENDING stage exists under `FOR UPDATE SKIP
     * LOCKED`, so the database stays the single source of what needs doing. The
     * moment a message carries the stage to run, a duplicate delivery becomes a
     * double execution instead of a worker that claims nothing — and the
     * at-least-once guarantee stops being harmless.
     */
    const { sent, client } = fakeClient();

    await createGenerationQueue({ client, queueUrl: QUEUE_URL }).publish("j");

    const body = JSON.parse(String(sent[0].MessageBody)) as Record<
      string,
      unknown
    >;
    expect(Object.keys(body)).toEqual(["jobId"]);
    expect(body).not.toHaveProperty("stage");
    expect(body).not.toHaveProperty("attempt");
  });
});

describe("generationQueue without configuration", () => {
  it("publishes nothing, and does not fail", async () => {
    // `GENERATION_QUEUE_URL` unset is development and every test suite: the
    // worker polls `claimStage()` directly and no message is needed. A throw
    // here would make admission fail on a machine that is configured correctly.
    expect(process.env.GENERATION_QUEUE_URL).toBeUndefined();
    await expect(generationQueue().publish("job-123")).resolves.toBeUndefined();
  });
});
