#!/usr/bin/env node
import { sweepAbandonedStages } from "../src/repositories/claim.ts";
import { defaultDependencies, runOneStage } from "../src/generation/worker.ts";

/**
 * The generation worker: claim a stage, synthesize it, record the outcome.
 *
 * One process, polling. §3 asks for "best-effort immediate dispatch plus
 * scheduled recovery", and this is the recovery half on its own — which is the
 * whole mechanism until M09 brings SQS and the outbox. The claim does not
 * change then; the queue only decides when to look.
 *
 * Idle polling is deliberately slow. Nothing here is latency-critical: a
 * generation takes minutes of local synthesis, so a second of waiting to notice
 * it costs nothing, and a tight loop against a pooler this workspace shares
 * fifteen connections across costs everybody else.
 *
 * Refuses to start when the provider cannot run, rather than claiming stages and
 * failing them one by one. A worker that turns every generation into a failed
 * stage is worse than no worker: it spends reservations to produce nothing.
 *
 * A broken *worker* — an unreachable database, a full disk — crashes the process
 * instead of failing the stage it was holding. That is deliberate: the stage is
 * left in SUBMITTING for the sweep, because burning a reservation on an
 * infrastructure fault charges the user for the machine's problem. Only a
 * provider that genuinely could not synthesize this text fails a stage.
 */

const IDLE_PAUSE_MS = 1_000;

/**
 * How long a stage may go silent before the sweep takes it back.
 *
 * Generously more than the worker's 15-second heartbeat, because the cost of
 * being wrong is asymmetric: reclaiming a live worker's stage throws away real
 * synthesis, while waiting two minutes to recover a dead one costs two minutes.
 *
 * §5 proposes "~15 min" for the scheduled maintenance process. Two minutes is
 * chosen instead because the heartbeat makes the question precise — this is not
 * "has it probably finished by now", it is "has it stopped reporting" — and
 * because the stage it recovers is otherwise stuck for good.
 */
const ABANDONED_AFTER_MS = 120_000;

/** How often to look. Cheap: one indexed query against a bounded batch. */
const SWEEP_EVERY_MS = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const main = async () => {
  const unavailable = await defaultDependencies.provider.unavailableReason();
  if (unavailable !== null) {
    console.error(`[worker] not starting: ${unavailable}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `[worker] ready, engine ${defaultDependencies.provider.engine}. Ctrl-C to stop.`,
  );

  // Stops between stages rather than mid-synthesis: a stage abandoned in
  // SUBMITTING needs the sweep to recover it, and finishing the one in hand is
  // both quicker and tidier than interrupting it.
  //
  // A second Ctrl-C exits now. Without it the only way out during a long
  // synthesis is `kill`, because a local generation is minutes of `say` and the
  // first signal politely waits for all of it — which reads as a worker that
  // has stopped responding.
  let stopping = false;
  process.on("SIGINT", () => {
    if (stopping) {
      console.log("[worker] stopping now; the current stage stays SUBMITTING");
      process.exit(130);
    }
    console.log(
      "[worker] finishing the current stage, then stopping. Ctrl-C again to stop now.",
    );
    stopping = true;
  });

  // Once at startup, before claiming anything. The common case this exists for
  // is the previous run of this very process being killed mid-synthesis, and
  // waiting a minute to clear up after yourself is a minute of the product
  // refusing to regenerate the document you just interrupted.
  let sweptAt = 0;

  while (!stopping) {
    if (Date.now() - sweptAt >= SWEEP_EVERY_MS) {
      sweptAt = Date.now();
      const reclaimed = await sweepAbandonedStages({
        silentForMs: ABANDONED_AFTER_MS,
        safeToRedo: defaultDependencies.provider.interruptedAttemptIsSafeToRedo,
      });
      if (reclaimed > 0) {
        console.log(`[worker] reclaimed ${reclaimed} abandoned stage(s)`);
      }
    }

    const report = await runOneStage();

    if (report.kind === "idle") {
      await sleep(IDLE_PAUSE_MS);
      continue;
    }

    // Identifiers only. Never the text, never the provider's message — §10
    // forbids content in logs and this one is read over somebody's shoulder.
    console.log(
      `[worker] ${report.kind} ${report.stage.type} stage ${report.stage.stageId} of job ${report.stage.jobId}`,
    );
  }
};

await main();
