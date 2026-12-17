import type {
  AudioVersion,
  DocumentSummary,
  JobSummary,
  UsageSummary,
} from "@readalong/shared/contracts";
import { deriveUsage, seedDocuments, seedJobs, seedTexts } from "./fixtures";
import { isSimulated, projectAnyJob, type StoredJob } from "./stored-job";
import { seedVersions, sizeOf } from "./versions";
import { readCollection, writeCollection } from "./store";

/**
 * Reads and writes the mock records the handlers serve. Seeds an owner's
 * fixtures the first time that owner is read, so switching identity produces a
 * populated workspace without a setup step, and a reset repopulates rather than
 * leaving an empty app that looks broken.
 *
 * Seeding is per owner, not global: the outsider identity seeds to nothing,
 * which is correct — they are not allowlisted and have no workspace.
 */

const DOCUMENTS = "documents";
const JOBS = "jobs";
const VERSIONS = "versions";
const TEXTS = "texts";
const REPLAYS = "replays";

/**
 * A sentinel recording that this owner has been seeded. Without it, an owner
 * who deletes every document would be re-seeded on the next read and watch
 * their deletions undo themselves.
 */
const SEEDED = "seeded";

const hasSeeded = (userId: string): boolean =>
  readCollection<true>(userId, SEEDED, []).length > 0;

const markSeeded = (userId: string): void => {
  writeCollection(userId, SEEDED, [true]);
};

const ensureSeeded = (userId: string): void => {
  if (hasSeeded(userId)) return;
  const documents = seedDocuments(userId);
  writeCollection(userId, DOCUMENTS, documents);
  writeCollection(userId, JOBS, seedJobs(userId));
  // Derived from the documents rather than listed separately, so
  // `audioVersionCount` and the number of version records cannot disagree.
  writeCollection(userId, VERSIONS, seedVersions(documents));
  // The fixture document's body, so the reader has the exact snapshot its
  // committed marks address. Everything else falls through to filler.
  writeCollection(userId, TEXTS, seedTexts(userId));
  markSeeded(userId);
};

export const listDocuments = (userId: string): DocumentSummary[] => {
  ensureSeeded(userId);
  return readCollection<DocumentSummary>(userId, DOCUMENTS, []);
};

export const saveDocuments = (
  userId: string,
  documents: DocumentSummary[],
): void => {
  writeCollection(userId, DOCUMENTS, documents);
};

/**
 * Jobs, which come in two shapes.
 *
 * A job created through the generation endpoint carries a `simulation` and has
 * its stage states derived from the clock. A seeded fixture job predates that
 * and describes its states directly. Both are stored here, and callers narrow
 * with `isSimulated` — see `stored-job.ts`.
 */
export const listJobs = (userId: string): (JobSummary | StoredJob)[] => {
  ensureSeeded(userId);
  const jobs = readCollection<JobSummary | StoredJob>(userId, JOBS, []);
  return settleFinishedJobs(userId, jobs, Date.now());
};

/**
 * Write the recording a finished job produced.
 *
 * This is the one thing the projection cannot do. A job's *state* is a pure
 * function of its start time, but a recording is a record that has to exist
 * afterwards, and a pure function cannot create one. In M06 a worker does this;
 * here the first read that observes a settled job does it instead.
 *
 * Without it, generating from the app produced a job that reached "Done" and no
 * recording: the document page stayed empty, the usage page counted no bytes,
 * and — because the cache matches on version records — asking for the identical
 * recording again was admitted and reserved a second time, which is precisely
 * the double charge the cache exists to prevent.
 *
 * Idempotent by construction: it only acts on a job whose `audioVersionId` is
 * still null, and sets it in the same write.
 */
const producedSomething = (status: JobSummary["status"]): boolean =>
  status === "SUCCEEDED" || status === "PARTIAL";

const settleFinishedJobs = (
  userId: string,
  jobs: (JobSummary | StoredJob)[],
  nowMs: number,
): (JobSummary | StoredJob)[] => {
  const pending = jobs.filter(
    (job): job is StoredJob =>
      isSimulated(job) &&
      job.audioVersionId === null &&
      producedSomething(projectAnyJob(job, nowMs).status),
  );
  if (pending.length === 0) return jobs;

  const versions = listVersions(userId);
  const created: AudioVersion[] = [];
  const settled = new Map<string, string>();

  pending.forEach((job) => {
    const projected = projectAnyJob(job, nowMs);
    const succeeded = new Set(
      projected.stages
        .filter((stage) => stage.state === "SUCCEEDED")
        .map((stage) => stage.type),
    );
    // Which stages survived, not the aggregate. `PARTIAL` covers two different
    // recordings — audio that cannot highlight, and timings that cannot play —
    // and collapsing them is how a reader concludes the highlighting is broken
    // rather than absent (§7: capability is a fact about assets).
    const capability = succeeded.has("AUDIO")
      ? succeeded.has("MARKS")
        ? "FULL"
        : "AUDIO_ONLY"
      : "MARKS_ONLY";
    // No audio means no audio bytes. Claiming the duration of a recording that
    // cannot be played would put storage on the usage page that nothing holds.
    const durationMs =
      capability === "MARKS_ONLY" ? null : job.estimatedDurationMs;
    const versionId = `ver_${job.id.replace(/^job_/, "")}`;
    settled.set(job.id, versionId);
    created.push({
      id: versionId,
      documentId: job.documentId,
      snapshotId: `snap_${job.snapshotHash.slice(0, 10)}`,
      snapshotHash: job.snapshotHash,
      capability,
      compatibility: "CURRENT",
      voiceId: job.voiceId,
      languageCode: job.languageCode,
      durationMs,
      sizeBytes: sizeOf(durationMs),
      deleting: false,
      createdAt: new Date(nowMs).toISOString(),
    });
  });

  saveVersions(userId, [...created, ...versions]);

  const updated = jobs.map((job) => {
    const versionId = settled.get(job.id);
    return versionId === undefined
      ? job
      : { ...job, audioVersionId: versionId };
  });
  saveJobs(userId, updated);
  return updated;
};

export const saveJobs = (
  userId: string,
  jobs: (JobSummary | StoredJob)[],
): void => {
  writeCollection(userId, JOBS, jobs);
};

/**
 * A document's body text, stored separately from its summary.
 *
 * `DocumentSummary` carries a character count and no prose — it is what a list
 * row needs. The body lives here so that a document created in the editor can
 * be read back on its own page; without it the detail handler fell through to
 * fixture filler for text somebody had just written.
 */
export const readText = (userId: string, documentId: string): string | null => {
  ensureSeeded(userId);
  const entry = readCollection<{ id: string; text: string }>(
    userId,
    TEXTS,
    [],
  ).find((record) => record.id === documentId);
  return entry?.text ?? null;
};

export const writeText = (
  userId: string,
  documentId: string,
  text: string,
): void => {
  const texts = readCollection<{ id: string; text: string }>(userId, TEXTS, [])
    .filter((record) => record.id !== documentId)
    .concat({ id: documentId, text });
  writeCollection(userId, TEXTS, texts);
};

export const deleteText = (userId: string, documentId: string): void => {
  writeCollection(
    userId,
    TEXTS,
    readCollection<{ id: string; text: string }>(userId, TEXTS, []).filter(
      (record) => record.id !== documentId,
    ),
  );
};

export const listVersions = (userId: string): AudioVersion[] => {
  ensureSeeded(userId);
  return readCollection<AudioVersion>(userId, VERSIONS, []);
};

export const saveVersions = (
  userId: string,
  versions: AudioVersion[],
): void => {
  writeCollection(userId, VERSIONS, versions);
};

/** `YYYY-MM` for the current month, in UTC — accounting periods are not local. */
export const currentPeriod = (): string => new Date().toISOString().slice(0, 7);

/**
 * Responses already returned for an `idempotency-key`.
 *
 * A retried POST must replay rather than create a second job holding a second
 * reservation — the reason the client sends the header at all. Keyed per owner,
 * because a key is only unique within the caller that minted it.
 */
export type Replay = { key: string; body: unknown };

export const findReplay = (userId: string, key: string): Replay | undefined =>
  readCollection<Replay>(userId, REPLAYS, []).find(
    (replay) => replay.key === key,
  );

export const recordReplay = (userId: string, replay: Replay): void => {
  // Newest first and capped: this is a mock, and an unbounded log of every
  // generation ever requested would eat the same quota the app is measuring.
  const existing = readCollection<Replay>(userId, REPLAYS, []);
  writeCollection(userId, REPLAYS, [replay, ...existing].slice(0, 50));
};

/**
 * Give a document's CURRENT versions the real hash of its current text.
 *
 * Seeded versions carry `fixtureHash`, a deterministic stand-in minted without
 * WebCrypto — a hash-shaped value that is not the hash of anything. Phase 1
 * stores no snapshots, so `compatibility` is the authority, and the document
 * endpoint was already substituting the real hash into its *response* while
 * leaving the stored record a fiction.
 *
 * Anything comparing hashes therefore got a wrong answer from a field that
 * looked authoritative, which is worse than a field that is obviously absent.
 * This persists the substitution the response was making anyway, so the
 * cache-hit check can compare hashes and mean it. Idempotent: it writes only
 * when a hash actually differs.
 *
 * Phase 1 has no endpoint that edits a document's text — it is written once at
 * creation — so nothing yet has to flip CURRENT to OUTDATED. The moment such an
 * endpoint exists it must, and this is the field it will compare.
 */
export const alignCurrentSnapshotHashes = (
  userId: string,
  documentId: string,
  currentHash: string,
): AudioVersion[] => {
  const versions = listVersions(userId);
  let changed = false;
  const aligned = versions.map((version) => {
    if (
      version.documentId !== documentId ||
      version.compatibility !== "CURRENT" ||
      version.snapshotHash === currentHash
    ) {
      return version;
    }
    changed = true;
    return { ...version, snapshotHash: currentHash };
  });
  if (changed) saveVersions(userId, aligned);
  // This document's versions only. Returning the whole collection made the
  // document page list every recording in the account.
  return aligned.filter((version) => version.documentId === documentId);
};

export const readUsage = (userId: string): UsageSummary =>
  deriveUsage(
    listDocuments(userId),
    // Projected, not raw. `deriveUsage` reads `job.status`, and a simulated
    // job's *stored* status is the placeholder `"QUEUED"` that is never
    // updated — so every finished generation went on reporting its money as
    // reserved and none as consumed, permanently shrinking the allowance until
    // admission refused work that had completed minutes earlier.
    listJobs(userId).map((job) => projectAnyJob(job, Date.now())),
    // Storage is summed from the version records, so deleting a recording
    // actually moves the figure. It used to come from a static table keyed by
    // document, which meant removing one of two recordings freed nothing on the
    // usage page while the document page showed half the bytes gone.
    listVersions(userId),
    currentPeriod(),
  );
