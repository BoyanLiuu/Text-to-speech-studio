import {
  deletionResultSchema,
  documentDetailSchema,
  documentSummarySchema,
  updateDocumentRequestSchema,
} from "@readalong/shared/contracts";
import {
  describeProblem,
  titleProblemsOf,
  validateDraft,
} from "@readalong/shared/text";
import { apiError, apiOk, authorized } from "@readalong/server/http";
import { removeDocument } from "@readalong/server/storage";
import {
  findDocumentSummary,
  listJobsForDocument,
  listVersionsForDocument,
  readDocumentText,
  updateDocument,
} from "@readalong/server/repositories";

/**
 * Renaming and removing one document.
 *
 * `GET` was absent until slice 4 brought the jobs table: `documentDetailSchema`
 * requires `activity: jobSummarySchema[]`, and answering with an empty array
 * would have served a document that has jobs as one that has none — a lie the UI
 * has no way to detect. It is here now because `activity` has somewhere to come
 * from.
 *
 * The first routes to use the `context` argument, which `authorized` nearly
 * dropped: a one-parameter function is assignable to Next's two-parameter
 * handler type, so the earlier wrapper would have compiled here and left
 * `params` unreachable.
 */
type Context = { params: Promise<{ id: string }> };

export const GET = authorized<Context>(async (user, _request, context) => {
  const { id } = await context.params;

  /**
   * Four reads, and they do not depend on each other.
   *
   * The summary, the text, the recordings and the activity are independent
   * queries against one document; awaiting them in sequence would cost four
   * round trips to a pooler in another region. The ownership check is the first
   * one's `null`, and the rest are owner-scoped in their own right, so there is
   * no ordering requirement to respect.
   */
  const [summary, text, versions, activity] = await Promise.all([
    findDocumentSummary(user.id, id),
    readDocumentText(user.id, id),
    listVersionsForDocument(user.id, id),
    listJobsForDocument(user.id, id),
  ]);

  if (summary === null || text === null) {
    return apiError("NOT_FOUND", "No such document.");
  }

  return apiOk(documentDetailSchema, {
    document: summary,
    currentText: text.canonicalText,
    currentTextHash: text.hash,
    versions,
    activity,
  });
});

export const PATCH = authorized<Context>(async (user, request, context) => {
  const { id } = await context.params;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return apiError("VALIDATION_FAILED", "Body is not valid JSON.");
  }

  const parsed = updateDocumentRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return apiError("VALIDATION_FAILED", "Unrecognised fields.");
  }

  /**
   * The title as it will be stored, not as it arrived.
   *
   * `validateDraft` trims and normalizes, and `createDocument` stores
   * `validation.title` — so passing the raw string here would let a rename set a
   * title that `POST` would have cleaned up, and the two paths would disagree
   * about what the same input means. The text is a stand-in; only the title's
   * problems are considered, through the one shared rule.
   */
  let title: string | undefined;
  if (parsed.data.title !== undefined) {
    const validation = validateDraft(parsed.data.title, "placeholder");
    const problems = validation.ok ? [] : titleProblemsOf(validation.problems);
    if (problems.length > 0) {
      return apiError(
        "VALIDATION_FAILED",
        problems.map(describeProblem).join(" "),
        { problems },
      );
    }
    // `validation.ok` is always true here: the text is a valid stand-in, so the
    // only possible problems are the title's and the block above has returned
    // on those. Written as a throw rather than a fallback to the raw string,
    // because the fallback would store exactly the untrimmed title this whole
    // branch exists to prevent.
    if (!validation.ok) {
      throw new Error(
        "a title passed its own checks and still failed to validate",
      );
    }
    title = validation.title;
  }

  const updated = await updateDocument({
    ownerId: user.id,
    documentId: id,
    title,
    favorite: parsed.data.favorite,
  });

  // NOT_FOUND rather than 403 when the document belongs to somebody else.
  // "That exists but is not yours" confirms an id, and the id is the only thing
  // a caller would need in order to ask about it again.
  if (!updated) return apiError("NOT_FOUND", "No such document.");

  /**
   * The WHOLE summary, which is what the client parses.
   *
   * `document-detail.tsx` passes `documentSummarySchema` to `apiPatch` and the
   * mock returns a full summary. An earlier version of this answered
   * `{ title, favorite }`, which `safeParse` rejects for the missing `id`,
   * `codePointCount` and timestamps — so the favourite toggle would have
   * reported a failure for a write that had already committed. Precisely the
   * cross-implementation drift the header comment above claims to prevent.
   */
  const summary = await findDocumentSummary(user.id, id);
  if (summary === null) return apiError("NOT_FOUND", "No such document.");

  return apiOk(documentSummarySchema, summary);
});

export const DELETE = authorized<Context>(async (user, _request, context) => {
  const { id } = await context.params;

  const removed = await removeDocument({ ownerId: user.id, documentId: id });
  if (removed === null) return apiError("NOT_FOUND", "No such document.");

  return apiOk(deletionResultSchema, {
    id,
    // Honest today and not for long: there are no S3 objects before M09, so
    // nothing can be half-deleted. From M09 a version with assets becomes
    // DELETING until storage confirms, which is what `audio_versions.deleting`
    // is for.
    state: "REMOVED",
    releasedBytes: removed.releasedBytes,
    accountingRetained: true,
  });
});
