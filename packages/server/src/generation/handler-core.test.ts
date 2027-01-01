import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHandler, type RunOneStage } from "./handler-core.ts";
import type { StageReport } from "./worker.ts";

/**
 * The Lambda wrapper, with `runOneStage` stubbed.
 *
 * Injected rather than spied on: `runOneStage` is covered against a real
 * database by `worker.check.ts`, and importing it here would drag Prisma and a
 * `DATABASE_URL` into a suite that never queries. What is tested here is the queue contract — which
 * records are returned and which are not — because that is the only logic the
 * wrapper adds, and getting it wrong re-runs paid provider calls.
 *
 * **Nothing here has run on Lambda.** No function exists yet.
 */

const records = (...ids: string[]) => ({
  Records: ids.map((messageId) => ({ messageId })),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the generation handler", () => {
  it("claims once per record, not once per batch", async () => {
    // A job is two stages and each is a provider call. One claim per record
    // keeps every invocation bounded by one stage, which is what the function
    // timeout is set against.
    const runOneStage = vi.fn<RunOneStage>().mockResolvedValue({
      kind: "idle",
    });

    await makeHandler(runOneStage)(records("a", "b", "c"));

    expect(runOneStage).toHaveBeenCalledTimes(3);
  });

  it("returns nothing to the queue for an outcome that was recorded", async () => {
    /**
     * The assertion that stops a paid call being made twice.
     *
     * Every outcome `runOneStage` returns is already written down: a failure has
     * its stage marked FAILED with a diagnostic, a stale claim has been handed
     * back, `paused` means the kill switch is off and a retry would be refused
     * again. Redelivering any of them re-runs a decision that has been made —
     * and for a provider call already billed, pays for it again.
     */
    for (const kind of ["idle", "paused", "recorded", "stale", "failed"]) {
      const runOneStage = vi.fn<RunOneStage>().mockResolvedValue({
        kind,
        stage: {},
        diagnosticCode: "X",
      } as unknown as StageReport);

      const response = await makeHandler(runOneStage)(records("a"));
      expect(response.batchItemFailures, `${kind} must not redeliver`).toEqual(
        [],
      );
    }
  });

  it("returns only the record that threw", async () => {
    /**
     * Partial batch reporting, which is the whole reason `batchItemFailures`
     * exists. Without it one throw redelivers **every** record in the batch —
     * and since each record triggers a claim, that re-runs stages that already
     * succeeded.
     */
    let call = 0;
    const runOneStage = vi.fn<RunOneStage>().mockImplementation(() => {
      call += 1;
      return call === 2
        ? Promise.reject(new Error("database unreachable"))
        : Promise.resolve({ kind: "recorded" } as StageReport);
    });

    const response = await makeHandler(runOneStage)(
      records("first", "second", "third"),
    );

    expect(response.batchItemFailures).toEqual([{ itemIdentifier: "second" }]);
  });

  it("keeps going after one record throws", async () => {
    // A batch is independent records. Stopping at the first failure would leave
    // the rest unclaimed and unreported — neither done nor returned.
    const runOneStage = vi
      .fn<RunOneStage>()
      .mockRejectedValue(new Error("boom"));

    const response = await makeHandler(runOneStage)(records("a", "b"));

    expect(runOneStage).toHaveBeenCalledTimes(2);
    expect(response.batchItemFailures).toHaveLength(2);
  });

  it("logs the message and never the error object", async () => {
    // §8 keeps customer content out of logs, and a stack trace from the provider
    // path can carry the text being synthesized.
    const logged: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(...args);
    });
    const runOneStage = vi.fn<RunOneStage>().mockRejectedValue(
      Object.assign(new Error("provider said no"), {
        text: "the secret document",
      }),
    );

    await makeHandler(runOneStage)(records("a"));

    expect(logged).toHaveLength(1);
    expect(String(logged[0])).toContain("provider said no");
    expect(String(logged[0])).not.toContain("secret document");
  });
});
