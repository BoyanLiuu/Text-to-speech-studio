import { describe, expect, it, vi } from "vitest";
import { makeSweep, type SweepDependencies } from "./sweep-core.ts";

/**
 * The scheduled tick.
 *
 * Dependencies injected, so nothing here imports Prisma or needs a
 * `DATABASE_URL`. What is pinned is the ordering and the nudge rule, because
 * both are load-bearing: this tick is what turns a lost queue publish into a
 * delay rather than a stranded job, and it only does that if it looks for
 * PENDING work **after** reclaiming.
 *
 * **Nothing here has run on a schedule.** No rule exists yet.
 */

const deps = (overrides: Partial<SweepDependencies> = {}) => {
  const order: string[] = [];
  const dependencies: SweepDependencies = {
    reclaim: vi.fn(async () => {
      order.push("reclaim");
      return 0;
    }),
    countPending: vi.fn(async () => {
      order.push("countPending");
      return 0;
    }),
    nudge: vi.fn(async () => {
      order.push("nudge");
    }),
    ...overrides,
  };
  return { order, dependencies };
};

describe("the scheduled sweep", () => {
  it("reclaims before counting, or it misses what it just freed", async () => {
    /**
     * The ordering assertion, and it is not stylistic.
     *
     * A reclaimed stage goes back to PENDING. Counting first would miss exactly
     * the work this tick freed, and nothing would wake a worker for it until the
     * next one — the difference between recovering in minutes and recovering in
     * two ticks.
     */
    const { order, dependencies } = deps();

    await makeSweep(dependencies)();

    expect(order.slice(0, 2)).toEqual(["reclaim", "countPending"]);
  });

  it("does not wake anybody when there is nothing to claim", async () => {
    // A nudge per tick regardless would put a message on the queue every minute
    // for a worker to wake, find nothing and go back to sleep — paid
    // invocations for a question the count already answered.
    const { dependencies } = deps();

    const report = await makeSweep(dependencies)();

    expect(report).toEqual({ reclaimed: 0, pending: 0, nudged: false });
    expect(dependencies.nudge).not.toHaveBeenCalled();
  });

  it("wakes a worker once, whatever the backlog", async () => {
    /**
     * One message, not one per stage.
     *
     * The message says "look now" and the worker claims whatever it finds, so a
     * second for a second stage wakes a worker that claims nothing. The next
     * tick covers the rest, which also bounds this: a backlog drains at a
     * bounded rate rather than flooding the queue from a timer.
     */
    const { dependencies } = deps({
      countPending: vi.fn(async () => 25),
    });

    const report = await makeSweep(dependencies)();

    expect(report).toMatchObject({ pending: 25, nudged: true });
    expect(dependencies.nudge).toHaveBeenCalledTimes(1);
  });

  it("wakes a worker for the stages it reclaimed", async () => {
    // The case this exists for: a worker died holding a claim, the stage is
    // reclaimed to PENDING, and no queue message was ever going to arrive for
    // it. Without the nudge it waits for an unrelated generation to wake
    // somebody.
    const { dependencies } = deps({
      reclaim: vi.fn(async () => 2),
      countPending: vi.fn(async () => 2),
    });

    const report = await makeSweep(dependencies)();

    expect(report).toEqual({ reclaimed: 2, pending: 2, nudged: true });
  });
});
