/**
 * The only code that talks to Prisma.
 *
 * Route handlers call these; nothing above this layer composes a query. The
 * boundary is not ceremony — every one of these functions carries the
 * owner filter that *is* the authorization, and keeping queries in one place is
 * what makes "is every path owner-scoped" a question somebody can answer by
 * reading a file.
 */
export { admitGeneration } from "./admission.ts";
export { findAssetByVersion, type ServableAsset } from "./assets.ts";
export {
  readControls,
  reportControls,
  type RuntimeControls,
} from "./controls.ts";
export {
  claimStage,
  completeStageWithAsset,
  countPendingStages,
  failStage,
  sweepAbandonedStages,
  type ClaimedStage,
  type CompletionOutcome,
} from "./claim.ts";
export { readUsageSummary, reportBudget } from "./budget.ts";
export { readLedger, recordLedgerEvent, type LedgerWrite } from "./ledger.ts";
export type { AdmissionInput, AdmissionOutcome } from "./admission.ts";
export {
  countDocuments,
  findDocumentSummary,
  listDocumentSummaries,
  listDocumentTitles,
  listOwnerVersions,
  listVersionsForDocument,
  queryLibrary,
  readDocumentText,
  readReaderBundle,
  type UnsignedReaderBundle,
} from "./documents.ts";
export {
  findJobSummary,
  listActiveJobs,
  listJobsForDocument,
  listJobs,
} from "./jobs.ts";
export { retryStage } from "./retry.ts";
export { createDocument, updateDocument } from "./writes.ts";
