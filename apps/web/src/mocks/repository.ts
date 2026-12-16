import type {
  DocumentSummary,
  JobSummary,
  UsageSummary,
} from "@readalong/shared/contracts";
import { deriveUsage, seedDocuments, seedJobs } from "./fixtures";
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
  writeCollection(userId, DOCUMENTS, seedDocuments(userId));
  writeCollection(userId, JOBS, seedJobs(userId));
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

/** `YYYY-MM` for the current month, in UTC — accounting periods are not local. */
export const currentPeriod = (): string => new Date().toISOString().slice(0, 7);

export const readUsage = (userId: string): UsageSummary =>
  deriveUsage(listDocuments(userId), listJobs(userId), currentPeriod());
