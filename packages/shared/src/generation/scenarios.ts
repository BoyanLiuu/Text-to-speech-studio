/**
 * What a simulated generation does, and when.
 *
 * FEATURE_ARCHITECTURE.md §1 names eight things the simulator must cover:
 * success, long-running, partial failure, confirmed retry, ambiguous outcome,
 * quota rejection, storage full, and connection failure. The first five are
 * *lifecycles* — a job is admitted and then behaves a certain way. The last
 * three are *admission* refusals and never produce a job at all, which is why
 * they are not in this table.
 *
 * Each lifecycle is a schedule of offsets from the job's creation, in
 * milliseconds. That is the whole mechanism: a job stores when it started and
 * which scenario it is, and its current state is a pure function of those two
 * and the clock. Nothing is scheduled, so nothing has to be restarted — see
 * `projectJob`.
 */

export const GENERATION_SCENARIOS = [
  "success",
  "long-running",
  "partial-failure",
  "confirmed-failure",
  "ambiguous-outcome",
] as const;
export type GenerationScenario = (typeof GENERATION_SCENARIOS)[number];

/**
 * How one stage behaves: when it starts, when it settles, and how.
 *
 * `settlesAs` is the state it reaches, not a success flag — because
 * `NEEDS_RECONCILIATION` is neither success nor failure, and modelling it as a
 * boolean is precisely the mistake that makes an unknown outcome look
 * retryable.
 */
export type StageSchedule = {
  startsAtMs: number;
  settlesAtMs: number;
  settlesAs: "SUCCEEDED" | "FAILED" | "NEEDS_RECONCILIATION";
  /** Short machine code shown on the stage, never a provider log line. */
  diagnosticCode: string | null;
};

export type ScenarioSchedule = {
  audio: StageSchedule;
  marks: StageSchedule;
  /** What to tell someone looking at the jobs page about this run. */
  summary: string;
};

/**
 * Deliberately short. These are review timings, not production ones: a real
 * asynchronous Polly task takes minutes, and waiting minutes to see a state is
 * how a state stops being reviewed. The long-running case is long enough to be
 * navigated away from and come back to, and no longer.
 */
const SECOND = 1_000;

export const SCENARIO_SCHEDULES: Record<GenerationScenario, ScenarioSchedule> =
  {
    success: {
      audio: {
        startsAtMs: 0,
        settlesAtMs: 6 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      marks: {
        startsAtMs: 0,
        settlesAtMs: 4 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      summary: "Both stages succeed. The recording can be read along with.",
    },

    "long-running": {
      // Long enough to leave the page and come back to, which is the behaviour
      // under test — USER_FLOWS §2 says an accepted job "can be left while
      // processing".
      audio: {
        startsAtMs: 0,
        settlesAtMs: 45 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      marks: {
        startsAtMs: 0,
        settlesAtMs: 40 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      summary:
        "Takes long enough to navigate away from. Comes back still running, then succeeds.",
    },

    "partial-failure": {
      // The state D015 exists for: audio without timings. The recording plays and
      // cannot highlight, and the *successful* stage must not be thrown away.
      audio: {
        startsAtMs: 0,
        settlesAtMs: 6 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      marks: {
        startsAtMs: 0,
        settlesAtMs: 8 * SECOND,
        settlesAs: "FAILED",
        diagnosticCode: "MARKS_VALIDATION_FAILED",
      },
      summary:
        "Audio succeeds, word timings fail. Plays without highlighting, and only the timing stage can be retried.",
    },

    "confirmed-failure": {
      audio: {
        startsAtMs: 0,
        settlesAtMs: 5 * SECOND,
        settlesAs: "FAILED",
        diagnosticCode: "PROVIDER_REJECTED_REQUEST",
      },
      marks: {
        startsAtMs: 0,
        settlesAtMs: 5 * SECOND,
        settlesAs: "FAILED",
        diagnosticCode: "PROVIDER_REJECTED_REQUEST",
      },
      summary:
        "Both stages fail, and the failure is confirmed — so both can be retried.",
    },

    "ambiguous-outcome": {
      // The one most systems refuse to model. A paid call was made and the
      // outcome is unknown: retrying could pay twice, so nothing is offered until
      // reconciliation establishes what happened.
      audio: {
        startsAtMs: 0,
        settlesAtMs: 6 * SECOND,
        settlesAs: "SUCCEEDED",
        diagnosticCode: null,
      },
      marks: {
        startsAtMs: 0,
        settlesAtMs: 7 * SECOND,
        settlesAs: "NEEDS_RECONCILIATION",
        diagnosticCode: "PROVIDER_OUTCOME_UNKNOWN",
      },
      summary:
        "A paid call was made and the outcome is unknown. No retry is offered, because retrying could pay for it twice.",
    },
  };

/** Human-readable label for a development-only scenario control. */
export const SCENARIO_LABELS: Record<GenerationScenario, string> = {
  success: "Succeeds",
  "long-running": "Takes a while",
  "partial-failure": "Audio only (timings fail)",
  "confirmed-failure": "Fails outright",
  "ambiguous-outcome": "Outcome unknown",
};

/**
 * Admission refusals. Not scenarios a job *has* — a job that was refused does
 * not exist, which is the point: no reservation is taken and no concurrency
 * slot is used.
 */
export const ADMISSION_REFUSALS = ["quota", "storage", "connection"] as const;
export type AdmissionRefusal = (typeof ADMISSION_REFUSALS)[number];

export const REFUSAL_LABELS: Record<AdmissionRefusal, string> = {
  quota: "Refused: not enough allowance",
  storage: "Refused: storage full",
  connection: "Refused: cannot reach the service",
};
