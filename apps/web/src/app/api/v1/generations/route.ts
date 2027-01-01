import { generationQueue } from "@readalong/server/generation";
import {
  createGenerationRequestSchema,
  createGenerationResponseSchema,
} from "@readalong/shared/contracts";
import {
  NORMALIZATION_VERSION,
  hashCanonicalText,
  measure,
} from "@readalong/shared/text";
import {
  estimateDurationMs,
  findVoice,
  judgeEstimate,
} from "@readalong/shared/voices";
import { apiError } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import {
  admitGeneration,
  findJobSummary,
  readDocumentText,
} from "@readalong/server/repositories";

/**
 * Starting a generation.
 *
 * The route does the parts that need no lock — parse the body, find the voice,
 * recompute the document's hash, price the request — and hands the decision to
 * `admitGeneration`, which takes a row lock on the owner and makes every limit
 * decision inside one transaction. The split is deliberate: pricing is pure and
 * the same answer whenever it runs, while "is there room" and "is there money"
 * are only true for as long as nothing else is deciding the same thing.
 *
 * Answers **202**, not 201: accepted, not finished (§3). Nothing has been
 * synthesized when this returns, and the stages are both PENDING — M06's worker
 * is what moves them.
 */
export const POST = authorized(async (user, request) => {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return apiError("VALIDATION_FAILED", "Body is not valid JSON.");
  }

  const parsed = createGenerationRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return apiError("VALIDATION_FAILED", "Expected a document and a voice.");
  }

  const voice = findVoice(parsed.data.voiceId);
  if (voice === undefined) {
    return apiError(
      "VALIDATION_FAILED",
      `No voice called ${parsed.data.voiceId}.`,
    );
  }

  // The text and its hash come from the database and are recomputed here, never
  // taken from the request: FEATURE_ARCHITECTURE §2, and the hash is what binds
  // a recording to exact words.
  const stored = await readDocumentText(user.id, parsed.data.documentId);
  if (stored === null) return apiError("NOT_FOUND", "No such document.");

  const measurements = measure(stored.canonicalText);
  const hash = await hashCanonicalText(stored.canonicalText);

  /**
   * Priced against an unbounded budget, deliberately.
   *
   * `judgeEstimate` answers two different questions — "what does this cost" and
   * "can it be afforded" — and only the first is safe to ask out here. Whether
   * there is money left is decided inside the lock, against a figure read in the
   * same transaction that spends it. Asking here too would be a second answer,
   * computed from a budget that may already be stale.
   */
  const verdict = judgeEstimate(
    measurements.codePointCount,
    Number.MAX_SAFE_INTEGER,
  );
  if (!verdict.affordable) {
    // With an unbounded budget the only way to be unaffordable is the provider's
    // own ceiling. Refused out here rather than inside the lock, because no
    // amount of waiting or budget changes a length.
    return apiError(
      "PAYLOAD_TOO_LARGE",
      "This document is too long for the provider to synthesize in one piece.",
    );
  }

  const outcome = await admitGeneration({
    ownerId: user.id,
    documentId: parsed.data.documentId,
    voiceId: voice.id,
    languageCode: voice.languageCode,
    canonicalText: stored.canonicalText,
    snapshotHash: hash,
    // The version the stored text was normalized by. Part of a snapshot's
    // identity: the same source text normalized by a later version is a
    // DIFFERENT snapshot, and treating them as one would hand a recording the
    // offsets of the other.
    normalizationVersion: NORMALIZATION_VERSION,
    codePointCount: measurements.codePointCount,
    utf8ByteCount: measurements.utf8ByteCount,
    reservedMicrodollars: verdict.estimate.reservedMicrodollars,
    estimatedDurationMs: estimateDurationMs(verdict.estimate.billedCharacters),
    idempotencyKey: request.headers.get("idempotency-key"),
    /**
     * What was asked for, as one string.
     *
     * Built from the request rather than from anything derived, so "the same
     * request" means the same words the client sent. The snapshot hash is in it
     * because asking for the same document after an edit is a different request
     * — the same key should not hand back a recording of text that has changed.
     */
    requestFingerprint: `${parsed.data.documentId}:${voice.id}:${hash}`,
  });

  if (!outcome.ok) return apiError(outcome.code, outcome.message);

  /**
   * A cache hit answers **200**, an admission **202**.
   *
   * §8: "Generation returns 202 after durable transaction; cache hit 200", and
   * the mock already does this. The status is the one signal that separates
   * "money was reserved" from "nothing was charged" without reading the body,
   * and an earlier version of this route answered 202 for both.
   */
  if (outcome.kind === "cached") {
    return Response.json(
      createGenerationResponseSchema.parse({
        job: null,
        cached: true,
        existingVersionId: outcome.versionId,
        reservedMicrodollars: 0,
      }),
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  /**
   * Wake a worker, after the transaction that created the work has committed.
   *
   * Never inside it: a message naming a job a rollback then un-creates is a
   * phantom, and the worker that picks it up finds nothing and logs a fault for
   * something that never happened.
   *
   * **Swallowed, deliberately.** The job is admitted and the money is reserved;
   * failing the response now would tell the caller nothing started when
   * something did, and they would press Generate again. A publish that does not
   * land costs a delay rather than the work — the scheduled sweep claims PENDING
   * stages on a timer whether or not any message was sent, which is why that
   * sweep is not optional. See `generation/queue.ts`.
   */
  await generationQueue()
    .publish(outcome.jobId)
    .catch(() => undefined);

  // `kind` rather than `"jobId" in outcome`, which is what the first version
  // did — with fallbacks that misreported rather than failed: a missing id
  // looked up job `""`, got null, and still answered 202 with `job: null`.
  const job = await findJobSummary(user.id, outcome.jobId);
  if (job === null) {
    // The job was admitted a moment ago and is this caller's. Unreachable
    // short of the row being deleted in between, and worth failing loudly
    // rather than answering 202 with nothing in it.
    return apiError(
      "DEPENDENCY_UNAVAILABLE",
      "The job could not be read back.",
    );
  }

  return Response.json(
    createGenerationResponseSchema.parse({
      job,
      cached: false,
      existingVersionId: null,
      reservedMicrodollars: outcome.reservedMicrodollars,
    }),
    {
      // 202 per §3: accepted, not finished. Both stages are PENDING and M06's
      // worker is what moves them.
      status: 202,
      headers: { "cache-control": "no-store" },
    },
  );
});
