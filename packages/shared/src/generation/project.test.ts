import { describe, expect, it } from "vitest";
import type { JobStage, JobSummary } from "../contracts/index.ts";
import {
  aggregateStatus,
  projectJob,
  projectStage,
  retryableStages,
  SCENARIO_SCHEDULES,
  type JobSimulation,
} from "./index.ts";

/**
 * The projection is the correctness core of the generation simulator: a job's
 * state is a pure function of when it started, which scenario it is, and the
 * clock. Every case here passes a different `now` rather than faking timers,
 * which is only possible *because* it is pure — and that purity is the
 * requirement, not a convenience.
 */

const BASE: Omit<JobSummary, "status" | "stages"> = {
  id: "job_1",
  documentId: "doc_1",
  documentTitle: "A document",
  audioVersionId: null,
  voiceId: "Joanna",
  reservedMicrodollars: 8_000,
  createdAt: "2026-12-16T12:00:00.000Z",
  updatedAt: "2026-12-16T12:00:00.000Z",
};

const START = Date.parse("2026-12-16T12:00:00.000Z");

const sim = (over: Partial<JobSimulation> = {}): JobSimulation => ({
  createdAtMs: START,
  scenario: "success",
  ...over,
});

const stage = (
  state: JobStage["state"],
  type: JobStage["type"] = "AUDIO",
): JobStage => ({
  type,
  state,
  attempt: 1,
  diagnosticCode: null,
  startedAt: null,
  endedAt: null,
});

describe("state is derived from the clock, not from a timer", () => {
  it("reports the same state for the same elapsed time, however it was reached", () => {
    // The property a timer cannot have. A job started forty seconds ago is
    // forty seconds along whether anyone was watching — close the tab, come
    // back, and it has progressed rather than restarted.
    const simulation = sim({ scenario: "long-running" });
    const atTen = projectJob(BASE, simulation, START + 10_000);
    const alsoAtTen = projectJob(BASE, simulation, START + 10_000);

    expect(atTen).toEqual(alsoAtTen);
    expect(atTen.status).toBe("PROCESSING");

    // And later, without anything having run in between.
    expect(projectJob(BASE, simulation, START + 60_000).status).toBe(
      "SUCCEEDED",
    );
  });

  it("walks a stage through submitting, waiting, then settled", () => {
    // The midpoint matters: before it nothing has been sent to the provider,
    // after it a paid request is outstanding. That is the line between "nothing
    // has been paid for" and "something has".
    const simulation = sim();
    const settles = SCENARIO_SCHEDULES.success.audio.settlesAtMs;

    expect(projectStage(simulation, "AUDIO", START).state).toBe("SUBMITTING");
    expect(
      projectStage(simulation, "AUDIO", START + settles / 2 + 1).state,
    ).toBe("WAITING_PROVIDER");
    expect(projectStage(simulation, "AUDIO", START + settles).state).toBe(
      "SUCCEEDED",
    );
  });

  it("does not put an end time on a stage that has not settled", () => {
    // An end time on a running stage is how a fabricated ETA gets in, which
    // USER_FLOWS §3 forbids outright.
    const running = projectStage(
      sim({ scenario: "long-running" }),
      "AUDIO",
      START + 1_000,
    );
    expect(running.endedAt).toBe(null);

    const settled = projectStage(sim(), "AUDIO", START + 60_000);
    expect(settled.endedAt).not.toBe(null);
  });
});

describe("the five lifecycles", () => {
  it("success ends with both stages succeeded", () => {
    const job = projectJob(BASE, sim({ scenario: "success" }), START + 60_000);
    expect(job.status).toBe("SUCCEEDED");
    expect(job.stages.map((s) => s.state)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  });

  it("partial failure keeps the successful stage", () => {
    // D015: audio without timings plays and cannot highlight. Discarding the
    // successful stage would mean paying for it again, which is the whole
    // reason partial success is a product state.
    const job = projectJob(
      BASE,
      sim({ scenario: "partial-failure" }),
      START + 60_000,
    );
    expect(job.status).toBe("PARTIAL");
    expect(job.stages.find((s) => s.type === "AUDIO")?.state).toBe("SUCCEEDED");
    expect(job.stages.find((s) => s.type === "MARKS")?.state).toBe("FAILED");
  });

  it("confirmed failure fails both and offers both for retry", () => {
    const job = projectJob(
      BASE,
      sim({ scenario: "confirmed-failure" }),
      START + 60_000,
    );
    expect(job.status).toBe("FAILED");
    expect(retryableStages(job.stages).sort()).toEqual(["AUDIO", "MARKS"]);
  });

  it("an ambiguous outcome is neither success nor failure, and offers no retry", () => {
    // The state most systems refuse to model. A paid call was made and nobody
    // knows what happened; retrying could pay for it twice.
    const job = projectJob(
      BASE,
      sim({ scenario: "ambiguous-outcome" }),
      START + 60_000,
    );

    expect(job.status).toBe("NEEDS_RECONCILIATION");
    expect(retryableStages(job.stages)).toEqual([]);
    expect(job.stages.find((s) => s.type === "MARKS")?.diagnosticCode).toBe(
      "PROVIDER_OUTCOME_UNKNOWN",
    );
  });

  it("long-running is still running after the others would have finished", () => {
    const quick = SCENARIO_SCHEDULES.success.audio.settlesAtMs;
    expect(
      projectJob(BASE, sim({ scenario: "long-running" }), START + quick + 1_000)
        .status,
    ).toBe("PROCESSING");
  });
});

describe("aggregation order", () => {
  it("reports an unknown outcome even when the other stage succeeded", () => {
    // Unknown beats success: money is still committed, and the job must not
    // present as finished while part of it is unresolved.
    expect(
      aggregateStatus([
        stage("SUCCEEDED", "AUDIO"),
        stage("NEEDS_RECONCILIATION", "MARKS"),
      ]),
    ).toBe("NEEDS_RECONCILIATION");
  });

  it("reports an unknown outcome even when the other stage failed", () => {
    expect(
      aggregateStatus([
        stage("FAILED", "AUDIO"),
        stage("NEEDS_RECONCILIATION", "MARKS"),
      ]),
    ).toBe("NEEDS_RECONCILIATION");
  });

  it("calls a mixed result partial, not failed", () => {
    expect(
      aggregateStatus([stage("SUCCEEDED", "AUDIO"), stage("FAILED", "MARKS")]),
    ).toBe("PARTIAL");
  });

  it("distinguishes queued from processing", () => {
    expect(
      aggregateStatus([stage("PENDING", "AUDIO"), stage("PENDING", "MARKS")]),
    ).toBe("QUEUED");
    expect(
      aggregateStatus([
        stage("SUBMITTING", "AUDIO"),
        stage("PENDING", "MARKS"),
      ]),
    ).toBe("PROCESSING");
  });

  it("is still processing while one stage runs and the other has settled", () => {
    // The bug: treating "any stage settled" as the job settling, so a job
    // reports SUCCEEDED while its second stage is still outstanding.
    expect(
      aggregateStatus([
        stage("SUCCEEDED", "AUDIO"),
        stage("WAITING_PROVIDER", "MARKS"),
      ]),
    ).toBe("PROCESSING");
  });
});

describe("retry", () => {
  it("runs the retried stage from when it was retried, not from the start", () => {
    // The bug: replaying the original schedule, so a stage retried a minute
    // later appears to have already finished.
    const simulation = sim({
      scenario: "partial-failure",
      overrides: { MARKS: { restartedAtMs: 30_000, attempt: 2 } },
    });

    // Immediately after the retry it is running again, not settled.
    const justAfter = projectStage(simulation, "MARKS", START + 30_500);
    expect(justAfter.state).toBe("SUBMITTING");
    expect(justAfter.attempt).toBe(2);

    // And it succeeds on its own schedule from that point.
    expect(projectStage(simulation, "MARKS", START + 90_000).state).toBe(
      "SUCCEEDED",
    );
  });

  it("leaves the stage that already succeeded alone", () => {
    // Retrying the failed stage must not re-run the one that worked — that
    // would pay for it a second time.
    const simulation = sim({
      scenario: "partial-failure",
      overrides: { MARKS: { restartedAtMs: 30_000, attempt: 2 } },
    });
    const audio = projectStage(simulation, "AUDIO", START + 90_000);

    expect(audio.state).toBe("SUCCEEDED");
    expect(audio.attempt).toBe(1);
  });

  it("turns a partial job into a success once the retry lands", () => {
    const simulation = sim({
      scenario: "partial-failure",
      overrides: { MARKS: { restartedAtMs: 30_000, attempt: 2 } },
    });
    expect(projectJob(BASE, simulation, START + 90_000).status).toBe(
      "SUCCEEDED",
    );
  });
});
