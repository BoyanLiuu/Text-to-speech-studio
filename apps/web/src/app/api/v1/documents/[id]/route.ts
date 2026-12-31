import {
  deletionResultSchema,
  documentDetailSchema,
  documentSummarySchema,
  updateDocumentRequestSchema,
} from "@readalong/shared/contracts";
import { TEXT } from "@readalong/shared/limits";
import {
  admitDraft,
  describeProblem,
  textProblemsOf,
  titleProblemsOf,
  validateDraft,
} from "@readalong/shared/text";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { removeDocument } from "@readalong/server/storage";
import {
  findDocumentSummary,
  listJobsForDocument,
  listVersionsForDocument,
  readDocumentText,
  updateDocument,
} from "@readalong/server/repositories";

/**
 * Reading, editing and removing one document.
 *
 * `PATCH` carries three independent fields — title, favourite and text — and
 * editing the text is the one with consequences beyond the row. It replaces
 * `currentText` and its hash and **writes no snapshot**, so every recording
 * keeps the text it was made from and simply becomes derived-outdated. That is
 * D011: the snapshots are immutable and the database enforces it with a trigger,
 * which is what makes an edit a safe operation rather than one that silently
 * misaligns every word timing in the document.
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

  /**
   * Refuse an oversize body before decoding it.
   *
   * The same guard `POST /documents` carries, and for the same reason now that
   * this route accepts `text`: App Router handlers have no default body limit,
   * the field is unbounded in the schema, and `request.json()` allocates the
   * whole decoded string before anything can reject it. `content-length` is a
   * hint rather than a guarantee, so `admitDraft` still enforces the real
   * ceiling — this makes the common case cheap, that one makes every case
   * correct.
   */
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > TEXT.maxRawFileBytes) {
    return apiError(
      "PAYLOAD_TOO_LARGE",
      `This text is over the ${(TEXT.maxRawFileBytes / 1024 / 1024).toFixed(0)} MB upload limit.`,
    );
  }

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

  /**
   * The text as it will be stored, with the server's own hash.
   *
   * The mirror of the title branch above, stand-in and all: `admitDraft` needs
   * both fields, so a text-only edit hands it a placeholder title and then
   * considers only the text's problems. Running the *same* function as `POST`
   * is the point — an edit that the create path would have refused must not
   * succeed here, or the two ways into a document disagree about what is valid.
   *
   * The hash is recomputed from the canonical text and never read from the body
   * (FEATURE_ARCHITECTURE §2). It is also what `compatibility` is derived from,
   * so a wrong one here would silently mark every recording outdated — or worse,
   * current.
   */
  let text:
    { canonicalText: string; hash: string; codePointCount: number } | undefined;
  if (parsed.data.text !== undefined) {
    const admitted = await admitDraft("Placeholder title", parsed.data.text);
    const problems = admitted.ok ? [] : textProblemsOf(admitted.problems ?? []);
    if (!admitted.ok) {
      return apiError(
        admitted.code,
        problems.length > 0
          ? problems.map(describeProblem).join(" ")
          : admitted.message,
        problems.length > 0 ? { problems } : undefined,
      );
    }
    text = {
      canonicalText: admitted.canonicalText,
      hash: admitted.hash,
      codePointCount: admitted.codePointCount,
    };
  }

  const updated = await updateDocument({
    ownerId: user.id,
    documentId: id,
    title,
    favorite: parsed.data.favorite,
    text,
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
