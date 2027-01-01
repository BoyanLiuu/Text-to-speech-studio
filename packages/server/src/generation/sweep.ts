import {
  countPendingStages,
  sweepAbandonedStages,
} from "../repositories/claim.ts";
import { makeSweep } from "./sweep-core.ts";
import { generationQueue } from "./queue.ts";
import { defaultDependencies } from "./worker.ts";

/**
 * The scheduled sweep's Lambda entry point.
 *
 * Everything interesting is in `sweep-core.ts` and tested there; this supplies
 * the three real dependencies and is the only half that imports the database.
 *
 * The two constants are the local worker's, deliberately: a stage is abandoned
 * after two minutes of silence, and the schedule runs every minute. Matching
 * them means a worker that dies is recovered on roughly the same timescale
 * whether it was a process on a laptop or a function in an account.
 */

/** Silent for this long and the claim is treated as abandoned. */
const ABANDONED_AFTER_MS = 120_000;

export const handler = makeSweep({
  reclaim: () =>
    sweepAbandonedStages({
      silentForMs: ABANDONED_AFTER_MS,
      /**
       * Whether an interrupted attempt may be redone without paying twice.
       *
       * Asked of the provider rather than assumed, because the answer differs:
       * macOS `say` is free and local, so redoing costs nothing, while a Polly
       * call that may already have been billed is a different question
       * entirely. M10 is where this stops always being `true`.
       */
      safeToRedo: defaultDependencies.provider.interruptedAttemptIsSafeToRedo,
    }),
  countPending: countPendingStages,
  /** No job id: this nudge is not about one. See `GenerationQueue.publish`. */
  nudge: () => generationQueue().publish(),
});
