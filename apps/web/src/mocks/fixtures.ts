import type {
  DocumentSummary,
  JobSummary,
  UsageSummary,
} from "@readalong/shared/contracts";
import { isTerminalJobStatus } from "@readalong/shared/domain";
import { COST, RATE } from "@readalong/shared/limits";
import { GENERATED_DOCUMENTS } from "./generated-documents";
import { MOCK_IDENTITIES } from "./identities";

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

const DOCUMENTS_BY_OWNER: Record<string, DocumentSummary[]> = {
  [MOCK_IDENTITIES.boyan.userId]: [
    {
      id: "doc_meditations",
      title: "Meditations, Book II",
      codePointCount: 8_412,
      languageCodes: ["en-US"],
      tags: ["philosophy", "classics"],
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
      tags: ["language-learning"],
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
      tags: ["work"],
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
      tags: [],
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
      tags: [],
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
      tags: ["poetry"],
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
 * Bytes per second of synthesized audio.
 *
 * 8 kB/s is 64 kbps, which is what Polly's MP3 output runs at for a 24 kHz mono
 * stream. The earlier figure of 48 kB/s implied 384 kbps — absurd for mono
 * speech, and it put the seeded library at 257 % of the 1 GiB storage quota, so
 * the usage meter opened reading "2.5 GB of 1.0 GB" and every generation would
 * have failed admission the moment STORAGE_EXCEEDED is enforced. At the correct
 * rate the same fixtures occupy about 43 % of quota.
 *
 * Still a fixture rather than a measurement; M10 replaces it with real sizes.
 */
const BYTES_PER_AUDIO_SECOND = 8 * 1024;

/**
 * Bytes occupied by every audio version of a document, not just the latest.
 * `doc_meditations` carries two recordings, so a figure derived from
 * `latestVersion` alone would be wrong by a whole version — and would stay
 * wrong in the one direction that matters, under-reporting what a delete frees.
 *
 * Roughly 48 kB per audio second, a 24 kHz mono MP3. These are fixtures, not
 * measurements.
 */
const STORAGE_BYTES_BY_DOCUMENT: Record<string, number> = {
  // The generated library, at the same rough 48 kB per audio second. Spread in
  // first so a hand-written entry below still wins if ids ever collide.
  ...Object.fromEntries(
    GENERATED_DOCUMENTS.map((document) => [
      document.id,
      Math.round(
        ((document.latestVersion?.durationMs ?? 0) / 1000) *
          BYTES_PER_AUDIO_SECOND,
      ),
    ]),
  ),
  // Each of these is duration × 8 kB/s, rounded. `doc_meditations` counts two
  // recordings: 2 148 000 ms as Joanna plus an earlier 2 102 000 ms take, which
  // is why a figure derived from `latestVersion` alone was wrong.
  doc_meditations: 34_000_000,
  doc_spanish_news: 4_620_288,
  doc_release_notes: 3_293_184,
  doc_long_essay: 79_708_160,
  doc_untitled_draft: 0,
  doc_reader_poetry: 2_342_912,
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
  period: string,
): UsageSummary => {
  // A reservation is held for anything not yet settled, which includes a job
  // whose provider outcome is unknown: money is committed against it and only
  // reconciliation releases it. Terminal states are the complement, from the
  // shared definition rather than a list restated here.
  const reserved = jobs
    .filter((job) => !isTerminalJobStatus(job.status))
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  const consumed = jobs
    .filter((job) => job.status === "SUCCEEDED" || job.status === "PARTIAL")
    .reduce((total, job) => total + job.reservedMicrodollars, 0);

  const cap = COST.monthlySynthesisCapMicrodollars;

  // Storage is summed per *document*, from a side table, because
  // `DocumentSummary` only carries the latest version — and `doc_meditations`
  // has two. Deriving from `latestVersion.durationMs` under-reported every
  // older recording, so deleting a document freed less than it represented and
  // the figure drifted from the thing it describes.
  const usedBytes = documents.reduce(
    (total, document) => total + (STORAGE_BYTES_BY_DOCUMENT[document.id] ?? 0),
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

export const seedJobs = (userId: string): JobSummary[] =>
  structuredClone(JOBS_BY_OWNER[userId] ?? []);
