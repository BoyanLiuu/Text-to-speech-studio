import type {
  AudioVersion,
  DocumentSummary,
  JobSummary,
  UsageSummary,
} from "@readalong/shared/contracts";
import { isTerminalJobStatus } from "@readalong/shared/domain";
import {
  COST,
  RATE,
  periodStart,
  withinPeriod,
} from "@readalong/shared/limits";
import { GENERATED_DOCUMENTS } from "./generated-documents";
import { MOCK_IDENTITIES } from "./identities";
import { READING_ALONG_TEXT } from "./reading-along-text";
import type { StoredJob } from "./stored-job";

/**
 * Seed data, one set per mock identity. Chosen to make the states that are hard
 * to reach reachable on first load rather than only after driving the app:
 * a fully generated document, one whose text was edited after recording, one
 * that only produced audio, a job mid-flight, and a job whose outcome is
 * genuinely unknown.
 *
 * Timestamps are fixed strings rather than `Date.now()` offsets so a reload
 * shows the same thing twice — a prototype whose list reorders every refresh
 * is one you cannot review.
 */

/**
 * Measured duration of the committed fixture audio, from its manifest.
 *
 * A constant rather than a read of `manifest.json`: the seed runs in the browser
 * and synchronously, and the figure has to agree with the file. A test compares
 * the two.
 */
export const READING_ALONG_DURATION_MS = 94_105;

const DOCUMENTS_BY_OWNER: Record<string, DocumentSummary[]> = {
  [MOCK_IDENTITIES.boyan.userId]: [
    {
      /**
       * The one document with real matching audio.
       *
       * FEATURE_ARCHITECTURE.md §1 requires a "known matching sample to
       * demonstrate full reading" and forbids attaching mismatching marks to
       * arbitrary text. Every other fixture here declares a recording it does
       * not have, which is correct — a simulated job must not pretend to have
       * produced audio. This one's assets are committed under
       * `public/fixtures/reading-along/` and its marks were measured from the
       * audio, so the reader can be judged on real synchronization.
       *
       * `voiceId` is the macOS voice that actually spoke it, not a Polly voice.
       * Naming a catalog voice would be the same lie as mismatched marks.
       */
      id: "doc_reading_along",
      title: "Reading Along",
      codePointCount: [...READING_ALONG_TEXT].length,
      languageCodes: ["en-US"],
      favorite: false,
      audioVersionCount: 1,
      latestVersion: {
        id: "ver_reading_along",
        capability: "FULL",
        compatibility: "CURRENT",
        voiceId: "Samantha",
        durationMs: READING_ALONG_DURATION_MS,
      },
      createdAt: "2026-12-16T21:00:00.000Z",
      updatedAt: "2026-12-16T21:00:00.000Z",
    },
    {
      id: "doc_meditations",
      title: "Meditations, Book II",
      codePointCount: 8_412,
      languageCodes: ["en-US"],
      favorite: true,
      audioVersionCount: 2,
      latestVersion: {
        id: "ver_meditations_joanna",
        capability: "FULL",
        compatibility: "CURRENT",
        voiceId: "Joanna",
        durationMs: 2_148_000,
      },
      createdAt: "2026-11-28T09:14:00.000Z",
      updatedAt: "2026-12-09T18:02:00.000Z",
    },
    {
      id: "doc_spanish_news",
      title: "Noticias de la semana",
      codePointCount: 2_204,
      languageCodes: ["es-ES"],
      favorite: true,
      audioVersionCount: 1,
      latestVersion: {
        id: "ver_spanish_lucia",
        capability: "FULL",
        compatibility: "CURRENT",
        voiceId: "Lucia",
        durationMs: 564_000,
      },
      createdAt: "2026-12-01T07:30:00.000Z",
      updatedAt: "2026-12-11T08:45:00.000Z",
    },
    {
      // Edited after recording. The audio still plays against its own snapshot;
      // it just no longer matches the text on screen. D011.
      id: "doc_release_notes",
      title: "Release notes — draft 3",
      codePointCount: 1_867,
      languageCodes: ["en-GB"],
      favorite: false,
      audioVersionCount: 1,
      latestVersion: {
        id: "ver_release_amy",
        capability: "FULL",
        compatibility: "OUTDATED",
        voiceId: "Amy",
        durationMs: 402_000,
      },
      createdAt: "2026-12-04T13:20:00.000Z",
      updatedAt: "2026-12-14T21:11:00.000Z",
    },
    {
      // Audio succeeded, marks did not. Plays, cannot highlight. D015.
      id: "doc_long_essay",
      title: "On the difficulty of measuring anything",
      codePointCount: 41_980,
      languageCodes: ["en-US"],
      favorite: false,
      audioVersionCount: 1,
      latestVersion: {
        id: "ver_essay_matthew",
        capability: "AUDIO_ONLY",
        compatibility: "CURRENT",
        voiceId: "Matthew",
        durationMs: 9_732_000,
      },
      createdAt: "2026-12-07T16:05:00.000Z",
      updatedAt: "2026-12-07T16:48:00.000Z",
    },
    {
      // Never generated. The library's "no recording yet" state.
      id: "doc_untitled_draft",
      title: "Untitled draft",
      codePointCount: 318,
      languageCodes: [],
      favorite: false,
      audioVersionCount: 0,
      latestVersion: null,
      createdAt: "2026-12-15T06:40:00.000Z",
      updatedAt: "2026-12-15T06:40:00.000Z",
    },
  ],
  [MOCK_IDENTITIES.reader.userId]: [
    {
      id: "doc_reader_poetry",
      title: "Four short poems",
      codePointCount: 1_102,
      languageCodes: ["en-US"],
      favorite: false,
      audioVersionCount: 1,
      latestVersion: {
        id: "ver_reader_poetry_kendra",
        capability: "FULL",
        compatibility: "CURRENT",
        voiceId: "Kendra",
        durationMs: 286_000,
      },
      createdAt: "2026-12-10T11:00:00.000Z",
      updatedAt: "2026-12-10T11:26:00.000Z",
    },
  ],
  [MOCK_IDENTITIES.outsider.userId]: [],
};

const JOBS_BY_OWNER: Record<string, JobSummary[]> = {
  [MOCK_IDENTITIES.boyan.userId]: [
    {
      // In flight. Audio submitted and waiting on the provider; marks queued.
      id: "job_active_meditations",
      documentId: "doc_meditations",
      documentTitle: "Meditations, Book II",
      audioVersionId: null,
      status: "PROCESSING",
      stages: [
        {
          type: "AUDIO",
          state: "WAITING_PROVIDER",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-15T22:02:00.000Z",
          endedAt: null,
        },
        {
          type: "MARKS",
          state: "PENDING",
          attempt: 1,
          diagnosticCode: null,
          startedAt: null,
          endedAt: null,
        },
      ],
      voiceId: "Joanna",
      reservedMicrodollars: 67_296,
      createdAt: "2026-12-15T22:01:40.000Z",
      updatedAt: "2026-12-15T22:02:00.000Z",
    },
    {
      // The state most systems refuse to model: a paid call was made and the
      // outcome is unknown. Not failed, so no retry offered. USER_FLOWS.md §3.
      id: "job_uncertain_essay",
      documentId: "doc_long_essay",
      documentTitle: "On the difficulty of measuring anything",
      audioVersionId: "ver_essay_matthew",
      status: "NEEDS_RECONCILIATION",
      stages: [
        {
          type: "AUDIO",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-07T16:05:30.000Z",
          endedAt: "2026-12-07T16:44:10.000Z",
        },
        {
          type: "MARKS",
          state: "NEEDS_RECONCILIATION",
          attempt: 1,
          diagnosticCode: "PROVIDER_OUTCOME_UNKNOWN",
          startedAt: "2026-12-07T16:05:30.000Z",
          endedAt: null,
        },
      ],
      voiceId: "Matthew",
      reservedMicrodollars: 335_840,
      createdAt: "2026-12-07T16:05:00.000Z",
      updatedAt: "2026-12-07T16:48:00.000Z",
    },
    {
      id: "job_done_spanish",
      documentId: "doc_spanish_news",
      documentTitle: "Noticias de la semana",
      audioVersionId: "ver_spanish_lucia",
      status: "SUCCEEDED",
      stages: [
        {
          type: "AUDIO",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-11T08:44:00.000Z",
          endedAt: "2026-12-11T08:45:12.000Z",
        },
        {
          type: "MARKS",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-11T08:44:00.000Z",
          endedAt: "2026-12-11T08:44:58.000Z",
        },
      ],
      voiceId: "Lucia",
      reservedMicrodollars: 17_632,
      createdAt: "2026-12-11T08:43:50.000Z",
      updatedAt: "2026-12-11T08:45:12.000Z",
    },
  ],
  [MOCK_IDENTITIES.reader.userId]: [
    {
      id: "job_reader_poetry",
      documentId: "doc_reader_poetry",
      documentTitle: "Four short poems",
      audioVersionId: "ver_reader_poetry_kendra",
      status: "SUCCEEDED",
      stages: [
        {
          type: "AUDIO",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-10T11:25:00.000Z",
          endedAt: "2026-12-10T11:25:44.000Z",
        },
        {
          type: "MARKS",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-10T11:25:00.000Z",
          endedAt: "2026-12-10T11:25:31.000Z",
        },
      ],
      voiceId: "Kendra",
      reservedMicrodollars: 8_816,
      createdAt: "2026-12-10T11:24:50.000Z",
      updatedAt: "2026-12-10T11:25:44.000Z",
    },
  ],
  [MOCK_IDENTITIES.outsider.userId]: [],
};

/**
 * Usage is derived from the caller's *stored* documents and jobs, never from
 * the fixture maps above. Two reasons:
 *
 *  - `consumed + reserved + available` then always equals the cap. A dashboard
 *    whose three numbers do not add up is worse than no dashboard.
 *  - Deleting a document has to move the storage figure. Deriving from the
 *    fixtures would leave the usage page frozen while the library emptied,
 *    which is exactly the class of bug a mock backend is supposed to expose
 *    before a real one hides it behind a cache.
 */
export const deriveUsage = (
  documents: readonly DocumentSummary[],
  jobs: readonly JobSummary[],
  versions: readonly AudioVersion[],
  period: string,
): UsageSummary => {
  // A reservation is held for anything not yet settled, which includes a job
  // whose provider outcome is unknown: money is committed against it and only
  // reconciliation releases it. Terminal states are the complement, from the
  // shared definition rather than a list restated here.
  // Windowed to the accounting period, like the real admission is. The cap is
  // "per calendar month" and both implementations summed every job the owner
  // ever had against it — so four dollars of recordings spread over two months
  // left the third permanently refused, while this page went on showing
  // allowance remaining. Two numbers for one budget, and the one that spends
  // money never reset.
  const thisPeriod = jobs.filter((job) =>
    withinPeriod(new Date(job.createdAt)),
  );

  const reserved = thisPeriod
    .filter((job) => !isTerminalJobStatus(job.status))
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  // FAILED counts as consumed too. Money settles against a failure and is not
  // reusable (§4, and the rule retry depends on), so leaving it out of both
  // sides made a failed job's reservation vanish from the accounting — the usage
  // page showed allowance that had already been spent.
  const consumed = thisPeriod
    .filter(
      (job) =>
        job.status === "SUCCEEDED" ||
        job.status === "PARTIAL" ||
        job.status === "FAILED",
    )
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  const cap = COST.monthlySynthesisCapMicrodollars;

  // Summed from the version records themselves, which each carry the bytes they
  // occupy. Earlier versions of this derived from `latestVersion.durationMs`
  // (under-reporting every older recording) and then from a static table keyed
  // by document (which never moved when one recording of two was deleted).
  // Counting the things that actually take up space is the only version of this
  // that stays true.
  const usedBytes = versions.reduce(
    (total, version) => total + version.sizeBytes,
    0,
  );

  // Jobs created today, in UTC — the accounting period is not the viewer's
  // timezone. Counting every job the owner ever had read "3 of 20" on a day one
  // was created, and would read "21 of 20" as soon as M02 drove twenty.
  const today = new Date().toISOString().slice(0, 10);
  const createdToday = jobs.filter((job) =>
    job.createdAt.startsWith(today),
  ).length;

  return {
    period,
    synthesis: {
      capMicrodollars: cap,
      consumedMicrodollars: consumed,
      reservedMicrodollars: reserved,
      availableMicrodollars: Math.max(0, cap - consumed - reserved),
    },
    storage: {
      quotaBytes: COST.storageQuotaBytes,
      usedBytes,
      reservedBytes: 0,
    },
    jobsToday: {
      used: createdToday,
      limit: RATE.jobsPerUserPerDay,
    },
  };
};

export const seedDocuments = (userId: string): DocumentSummary[] => {
  const hand = structuredClone(DOCUMENTS_BY_OWNER[userId] ?? []);
  // Only the primary identity gets the bulk library. The second one stays small
  // on purpose: it is there to demonstrate owner scoping, and that is clearest
  // when its library is visibly, obviously different rather than merely
  // differently ordered.
  if (userId !== MOCK_IDENTITIES.boyan.userId) return hand;
  return [...hand, ...structuredClone(GENERATED_DOCUMENTS)];
};

/**
 * Stored body text for seeded documents.
 *
 * Only the fixture document has one. The rest fall through to
 * `placeholderTextFor`, which is honest about being filler — and which must stay
 * that way, because text the reader could play against audio it does not have is
 * exactly what §1 forbids.
 */
export const seedTexts = (userId: string): { id: string; text: string }[] =>
  userId === MOCK_IDENTITIES.boyan.userId
    ? [{ id: "doc_reading_along", text: READING_ALONG_TEXT }]
    : [];

/**
 * The job fixtures, with the two period-sensitive ones anchored to seeding.
 *
 * `job_active_meditations` describes a running job, and a fixture cannot
 * describe one honestly: written as a fixed `PROCESSING` with no simulation, it
 * was running *forever*. That cost two real things — it permanently occupied
 * one of the two concurrency slots, so a freshly seeded user's second
 * generation was refused with "2 generations are already running" when they had
 * started one; and it kept `isRunningJobStatus` true, so the dashboard's
 * five-second poll never stopped, which is the exact condition D022's stop rule
 * exists to prevent.
 *
 * Giving it a simulation starting at seed time makes it genuinely in flight on
 * the first visit and lets it finish while being watched — which is also the
 * more reviewable fixture, since a job that completes is the thing to look at.
 *
 * ### And `job_uncertain_essay`, for a different reason
 *
 * Usage is reported **per accounting period** — `deriveUsage` counts only jobs
 * whose `createdAt` falls in the current UTC month. That fixture was pinned to
 * 2026-12-07, so the moment UTC rolled into January the reservation it is
 * supposed to demonstrate vanished from the usage page, and
 * `repository.test.ts` failed with reserved 67,296 against an exposure of
 * 335,840 — the in-flight job alone, measured against a reconciliation job the
 * period no longer contained.
 *
 * The job's whole purpose is to show that **an unresolved provider call still
 * holds money this month**. A fixed date makes that claim about a month that has
 * passed, which is to say about nothing.
 *
 * **An age does not work either**, which is the part worth writing down: "two
 * days before seeding" is still last month when the mock is seeded on the 1st,
 * and the first attempt at this fix failed that way — the job landed on
 * 2026-12-30, an hour into January, and the usage page went on ignoring it. A
 * fixture that must be inside the accounting period has to be anchored to the
 * **period**, not to now: two days ago, but never earlier than the period began.
 *
 * The remaining fixtures keep their fixed dates deliberately — they are finished
 * work, and finished work falling out of the period is what a period is for.
 */
const UNCERTAIN_AGE_MS = 2 * 24 * 60 * 60 * 1000;

/** Two days before `nowMs`, clamped to the start of the accounting period. */
const uncertainStartedAt = (nowMs: number): string =>
  new Date(
    Math.max(periodStart(new Date(nowMs)).getTime(), nowMs - UNCERTAIN_AGE_MS),
  ).toISOString();
export const seedJobs = (
  userId: string,
  nowMs: number = Date.now(),
): (JobSummary | StoredJob)[] =>
  structuredClone(JOBS_BY_OWNER[userId] ?? []).map((job) => {
    if (job.id === "job_uncertain_essay") {
      const startedAt = uncertainStartedAt(nowMs);
      return {
        ...job,
        createdAt: startedAt,
        updatedAt: startedAt,
        // The stages move with it: a job created two days ago whose audio
        // succeeded three weeks earlier is not a story, it is a bug report.
        stages: job.stages.map((stage) => ({
          ...stage,
          startedAt: stage.startedAt === null ? null : startedAt,
          endedAt: stage.endedAt === null ? null : startedAt,
        })),
      };
    }
    return job.id === "job_active_meditations"
      ? ({
          ...job,
          createdAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
          snapshotHash: "0".repeat(64),
          languageCode: "en-US",
          perStageMicrodollars: Math.round(job.reservedMicrodollars / 2),
          estimatedDurationMs: 2_148_000,
          simulation: { createdAtMs: nowMs, scenario: "long-running" },
        } satisfies StoredJob)
      : job;
  });
