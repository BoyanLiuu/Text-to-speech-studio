import type { JobStage, JobSummary } from "../contracts/index.ts";
import {
  isRetryableStageState,
  type JobStatus,
  type StageState,
  type StageType,
} from "../domain/index.ts";
import {
  SCENARIO_SCHEDULES,
  type GenerationScenario,
  type StageSchedule,
} from "./scenarios.ts";

/**
 * Where a simulated job has got to.
 *
 * **A pure function of three things: when it started, which scenario it is, and
 * what time it is now.** No timers, no intervals, nothing scheduled —
 * FEATURE_ARCHITECTURE.md §1 requires that "reload can derive simulated state
 * without background timers", and this is that requirement as code.
 *
 * The practical difference is what a reload does. With a timer, closing the tab
 * loses the job's progress and reopening restarts it from the beginning — which
 * teaches the UI that work does not survive navigation, when the entire point
 * of a durable job is that it does. Deriving from a stored timestamp means a
 * job started forty seconds ago is forty seconds along, whether or not anyone
 * was watching.
 *
 * It is also why this is testable without faking timers: pass a different
 * `now`.
 */

/** A stage that has been retried carries its own later start. */
export type StageOverride = {
  /** Milliseconds from the job's creation at which this attempt began. */
  restartedAtMs: number;
  attempt: number;
};

export type JobSimulation = {
  /** When the job was created, as epoch milliseconds. */
  createdAtMs: number;
  scenario: GenerationScenario;
  /** Per-stage retries, keyed by stage type. */
  overrides?: Partial<Record<StageType, StageOverride>>;
};

const stateOf = (
  schedule: StageSchedule,
  elapsedMs: number,
): { state: StageState; diagnosticCode: string | null } => {
  if (elapsedMs < schedule.startsAtMs) {
    return { state: "PENDING", diagnosticCode: null };
  }

  if (elapsedMs < schedule.settlesAtMs) {
    // Halfway through, a provider request has been made and is outstanding.
    // Before that it is still being submitted. The distinction matters because
    // it is the line between "nothing has been paid for" and "something has".
    const midpoint =
      schedule.startsAtMs + (schedule.settlesAtMs - schedule.startsAtMs) / 2;
    return {
      state: elapsedMs < midpoint ? "SUBMITTING" : "WAITING_PROVIDER",
      diagnosticCode: null,
    };
  }

  return {
    state: schedule.settlesAs,
    diagnosticCode: schedule.diagnosticCode,
  };
};

const scheduleFor = (
  simulation: JobSimulation,
  type: StageType,
): { schedule: StageSchedule; offsetMs: number; attempt: number } => {
  const base =
    type === "AUDIO"
      ? SCENARIO_SCHEDULES[simulation.scenario].audio
      : SCENARIO_SCHEDULES[simulation.scenario].marks;
  const override = simulation.overrides?.[type];

  if (override === undefined) {
    return { schedule: base, offsetMs: 0, attempt: 1 };
  }

  // A retried stage runs the *success* schedule from the moment it was
  // retried. A retry that reproduced the original failure would make the retry
  // button pointless to press, and the thing under test is the accounting and
  // the state transitions, not a second failure.
  return {
    schedule: SCENARIO_SCHEDULES.success[type === "AUDIO" ? "audio" : "marks"],
    offsetMs: override.restartedAtMs,
    attempt: override.attempt,
  };
};

export const projectStage = (
  simulation: JobSimulation,
  type: StageType,
  nowMs: number,
): JobStage => {
  const { schedule, offsetMs, attempt } = scheduleFor(simulation, type);
  const elapsedMs = nowMs - simulation.createdAtMs - offsetMs;
  const { state, diagnosticCode } = stateOf(schedule, elapsedMs);

  const startedAtMs = simulation.createdAtMs + offsetMs + schedule.startsAtMs;
  const settledAtMs = simulation.createdAtMs + offsetMs + schedule.settlesAtMs;

  return {
    type,
    state,
    attempt,
    diagnosticCode,
    startedAt: state === "PENDING" ? null : new Date(startedAtMs).toISOString(),
    // Only once it has actually settled. An end time on a running stage is the
    // sort of detail that quietly becomes a fabricated ETA.
    endedAt:
      state === "SUCCEEDED" ||
      state === "FAILED" ||
      state === "NEEDS_RECONCILIATION"
        ? new Date(settledAtMs).toISOString()
        : null,
  };
};

/**
 * The job's status, aggregated from its stages.
 *
 * Order matters, and it is not the obvious one:
 *
 *  1. **Unknown beats everything.** If any stage's outcome is unresolved the
 *     job is `NEEDS_RECONCILIATION`, even when the other stage succeeded —
 *     because money is still committed and nothing may be retried yet.
 *  2. **Still running beats settled.** Any stage not yet terminal means
 *     `PROCESSING`.
 *  3. **Mixed outcomes are `PARTIAL`, not `FAILED`.** The successful stage is
 *     real and is not thrown away (D015).
 */
/**
 * The same rule over bare states.
 *
 * `aggregateStatus` reads nothing but `state`, and callers that only need a
 * status were either fetching five more columns per stage to satisfy the
 * parameter or — worse — inventing them. One did: a `type: "AUDIO"` filled in for
 * every stage, correct only for as long as this function keeps ignoring it.
 *
 * `aggregateStatus` delegates, so there is still one definition.
 */
export const aggregateStatusOfStates = (
  states: readonly StageState[],
): JobStatus => {
  if (states.includes("NEEDS_RECONCILIATION")) return "NEEDS_RECONCILIATION";
  if (states.includes("CANCELLED")) return "CANCELLED";

  const settled = states.filter(
    (state) => state === "SUCCEEDED" || state === "FAILED",
  );
  if (settled.length < states.length) {
    return states.every((state) => state === "PENDING")
      ? "QUEUED"
      : "PROCESSING";
  }

  const succeeded = settled.filter((state) => state === "SUCCEEDED");
  if (succeeded.length === states.length) return "SUCCEEDED";
  if (succeeded.length === 0) return "FAILED";
  return "PARTIAL";
};

export const aggregateStatus = (stages: JobStage[]): JobStatus =>
  aggregateStatusOfStates(stages.map((stage) => stage.state));

/**
 * Which stages may be retried.
 *
 * Only a *confirmed* failure. A stage whose outcome is unknown is deliberately
 * absent: retrying it could pay the provider a second time for work that may
 * already have been done, and FEATURE_ARCHITECTURE.md §3 permits a retry only
 * from a confirmed failed stage.
 */
export const retryableStages = (stages: JobStage[]): StageType[] =>
  stages
    .filter((stage) => isRetryableStageState(stage.state))
    .map((stage) => stage.type);

/** The whole job, projected. */
export const projectJob = (
  base: Omit<JobSummary, "status" | "stages">,
  simulation: JobSimulation,
  nowMs: number,
): JobSummary => {
  const stages = [
    projectStage(simulation, "AUDIO", nowMs),
    projectStage(simulation, "MARKS", nowMs),
  ];

  const settledTimes = stages
    .map((stage) => stage.endedAt)
    .filter((value): value is string => value !== null);

  return {
    ...base,
    status: aggregateStatus(stages),
    stages,
    // The job's own `updatedAt` follows its stages, so the jobs list can sort by
    // it and a running job does not look stale.
    updatedAt:
      settledTimes.length > 0
        ? (settledTimes.sort().at(-1) ?? base.updatedAt)
        : new Date(nowMs).toISOString(),
  };
};
