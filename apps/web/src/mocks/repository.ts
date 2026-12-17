import type {
  AudioVersion,
  DocumentSummary,
  JobSummary,
  UsageSummary,
} from "@readalong/shared/contracts";
import { deriveUsage, seedDocuments, seedJobs } from "./fixtures";
import { seedVersions } from "./versions";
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

export const listJobs = (userId: string): JobSummary[] => {
  ensureSeeded(userId);
  return readCollection<JobSummary>(userId, JOBS, []);
};

export const saveJobs = (userId: string, jobs: JobSummary[]): void => {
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

export const readUsage = (userId: string): UsageSummary =>
  deriveUsage(
    listDocuments(userId),
    listJobs(userId),
    // Storage is summed from the version records, so deleting a recording
    // actually moves the figure. It used to come from a static table keyed by
    // document, which meant removing one of two recordings freed nothing on the
    // usage page while the document page showed half the bytes gone.
    listVersions(userId),
    currentPeriod(),
  );
