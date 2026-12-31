import {
  createDocumentRequestSchema,
  createDocumentResponseSchema,
  documentLibrarySchema,
  parseDocumentQuery,
} from "@readalong/shared/contracts";
import { TEXT } from "@readalong/shared/limits";
import { admitDraft } from "@readalong/shared/text";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { createDocument, queryLibrary } from "@readalong/server/repositories";

/**
 * The library, and new documents in it.
 *
 * Both halves lean on `packages/shared` for the decisions rather than making
 * them here: `parseDocumentQuery` reads the filters and `admitDraft` decides
 * whether a draft may be stored, so "refused identically by both
 * implementations" is structural rather than a promise the route makes about
 * itself.
 */
export const GET = authorized(async (user, request) => {
  const parsed = parseDocumentQuery(new URL(request.url).searchParams);

  if (!parsed.success) {
    return apiError(
      "VALIDATION_FAILED",
      "One or more library filters are not valid.",
      { issues: parsed.error.issues.map((issue) => issue.message) },
    );
  }

  return apiOk(documentLibrarySchema, await queryLibrary(user.id, parsed.data));
});

export const POST = authorized(async (user, request) => {
  /**
   * Refuse an oversize body before decoding it.
   *
   * `admitDraft` enforces the same ceiling, and only after `request.json()` has
   * allocated the whole decoded string — App Router route handlers have no
   * default body limit (`bodySizeLimit` covers Server Actions only), and
   * `createDocumentRequestSchema` leaves `text` unbounded. So an authenticated
   * caller posting 500 MB of JSON had the process build all of it before
   * answering 413.
   *
   * `content-length` can be absent or wrong — it is a hint, not a guarantee —
   * which is why `admitDraft`'s check stays. This one makes the common case
   * cheap; that one makes every case correct.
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

  const parsed = createDocumentRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return apiError("VALIDATION_FAILED", "Expected a title and text.");
  }

  const admitted = await admitDraft(parsed.data.title, parsed.data.text);
  if (!admitted.ok) {
    return apiError(
      admitted.code,
      admitted.message,
      admitted.problems === undefined
        ? undefined
        : { problems: admitted.problems },
    );
  }

  /**
   * `idempotency-key` is sent by the editor and is NOT honoured here yet.
   *
   * The mock keeps a replay cache in local storage; the real one needs somewhere
   * to put it, and there is no table for it until the generation work in slice
   * 4 brings one. Until then a lost 201 followed by a second Save creates two
   * documents with identical text, and nothing catches it — stated here rather
   * than left for somebody to discover, because an ignored idempotency header is
   * indistinguishable from an honoured one right up until it matters.
   */
  const document = await createDocument({
    ownerId: user.id,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });

  return new Response(
    JSON.stringify(
      createDocumentResponseSchema.parse({
        document,
        canonical: {
          hash: admitted.hash,
          normalizationVersion: admitted.normalizationVersion,
          codePointCount: admitted.codePointCount,
          utf8ByteCount: admitted.utf8ByteCount,
        },
      }),
    ),
    {
      status: 201,
      headers: {
        "content-type": "application/json",
        // §8: private responses are never stored. `apiOk` sets this and answers
        // 200; a creation answers 201, so the header is set here rather than
        // teaching `apiOk` about status codes it has one caller for.
        "cache-control": "no-store",
      },
    },
  );
});
