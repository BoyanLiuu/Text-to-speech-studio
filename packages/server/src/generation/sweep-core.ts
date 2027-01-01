/**
 * The scheduled tick, with its work injected.
 *
 * Two jobs, and they answer different questions — which is the whole reason this
 * runs on a timer rather than being folded into the worker.
 *
 * 1. **Reclaim stages whose worker went silent.** Claimed, heartbeat stale,
 *    nobody coming back. `sweepAbandonedStages` does this and the local worker
 *    loop already called it; on Lambda there is no loop to call it from.
 *
 * 2. **Wake a worker if anything is waiting to be claimed.** A stage that was
 *    never claimed has no stale heartbeat, so the first job cannot see it — and
 *    that is precisely the state a lost queue publish leaves behind. Admission
 *    commits the rows, the message never lands, and the stage sits PENDING with
 *    nobody woken. `queue.ts` records that gap and names this as what closes it.
 *
 * **That second job is why this is not optional.** Without it, a publish that
 * fails costs the job rather than a few minutes — and an outbox, which is the
 * proper answer, was deferred by F001 until there was something to publish to.
 *
 * Separate from `sweep.ts` for the reason `handler-core.ts` is separate: testing
 * it should not import Prisma and require a `DATABASE_URL` in a suite that never
 * queries.
 */

export type SweepDependencies = {
  /** Returns how many stages it reclaimed. */
  readonly reclaim: () => Promise<number>;
  /** How many stages are waiting for somebody to claim them. */
  readonly countPending: () => Promise<number>;
  /** Wakes a worker. The argument is a nudge, not an instruction — see queue.ts. */
  readonly nudge: () => Promise<void>;
};

export type SweepReport = {
  readonly reclaimed: number;
  readonly pending: number;
  readonly nudged: boolean;
};

export const makeSweep =
  (dependencies: SweepDependencies) => async (): Promise<SweepReport> => {
    /**
     * Reclaim first, count second.
     *
     * A reclaimed stage goes back to PENDING, so counting before reclaiming
     * would miss exactly the work this tick just freed — and nothing would wake
     * a worker for it until the next one. The order is the difference between a
     * sweep that recovers in minutes and one that recovers in two ticks.
     */
    const reclaimed = await dependencies.reclaim();
    const pending = await dependencies.countPending();

    /**
     * One nudge, not one per stage.
     *
     * The message says "look now" and the worker claims whatever it finds, so a
     * second message for a second stage is a worker that claims nothing. The
     * next tick covers anything still waiting, which is also what bounds this:
     * a backlog drains at one stage per tick plus however many the queue is
     * already carrying, rather than flooding the queue from a timer.
     */
    if (pending === 0) return { reclaimed, pending, nudged: false };

    await dependencies.nudge();
    return { reclaimed, pending, nudged: true };
  };
