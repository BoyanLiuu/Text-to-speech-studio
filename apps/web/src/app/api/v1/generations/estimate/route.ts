import {
  estimateRequestSchema,
  estimateResponseSchema,
} from "@readalong/shared/contracts";
import {
  countUtf8Bytes,
  describeIssue,
  normalizeText,
} from "@readalong/shared/text";
import { TEXT } from "@readalong/shared/limits";
import { describeEstimate, findVoice } from "@readalong/shared/voices";
import { apiError, apiOk } from "@readalong/server/http";
import { authorized } from "@/lib/http/authorized";
import { reportBudget } from "@readalong/server/repositories";

/**
 * What a generation of this text would cost.
 *
 * Priced from the submitted text rather than from a stored document: the editor
 * asks while the draft is still being typed, which is the whole point — the cost
 * has to be visible while it can still change something. Nothing is written and
 * nothing is reserved.
 *
 * The allowance comes from `reportBudget`, which reads without either of the
 * locks admission takes. That is correct here and would not be there: a figure
 * shown on screen is true when read and may be stale a moment later, while a
 * figure *spent against* must be read in the transaction that spends it.
 *
 * It is the **shared** allowance, across every allowlisted account, because that
 * is the figure admission compares against. Quoting this account's own remaining
 * would price a generation the server then refuses.
 */
export const POST = authorized(async (user, request) => {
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

  const parsed = estimateRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return apiError("VALIDATION_FAILED", "Expected text and a voice.");
  }

  // The raw ceiling again, because `content-length` is a hint and the schema's
  // own bound is a payload ceiling rather than the product's.
  if (countUtf8Bytes(parsed.data.text) > TEXT.maxRawFileBytes) {
    return apiError(
      "PAYLOAD_TOO_LARGE",
      `This text is over the ${(TEXT.maxRawFileBytes / 1024 / 1024).toFixed(0)} MB upload limit.`,
    );
  }

  // The voice, which this route parsed and then ignored. An unknown one got a
  // priced, affordable estimate while `POST /generations` refused it outright —
  // the same "free estimate for work that cannot happen" the text check below
  // exists to prevent, on the field right next to it. It also matters the day
  // pricing stops being flat across voices.
  if (findVoice(parsed.data.voiceId) === undefined) {
    return apiError(
      "VALIDATION_FAILED",
      `No voice called ${parsed.data.voiceId}.`,
    );
  }

  /**
   * Counted from canonical text, and refused outright when there is none.
   *
   * Normalization composes and trims, so an estimate taken before it is wrong
   * in the direction that matters for CJK.
   *
   * Text that cannot be normalized is **refused, not priced at zero**. The first
   * version of this route argued the opposite — that blanking the figure hides
   * by how much a document is over — and that reasoning belongs to the
   * character count, not to the price. Substituting zero reported
   * "$0.0000, affordable" for fifty thousand characters containing one control
   * character, text the create endpoint then refuses outright; a free estimate
   * for work that cannot happen is the most misleading answer available. The
   * mock has said so since M02.
   */
  const normalized = normalizeText(parsed.data.text);
  if (!normalized.ok) {
    return apiError(
      "VALIDATION_FAILED",
      "This text contains characters that cannot be synthesized, so it cannot be priced.",
      { issues: normalized.issues.map(describeIssue) },
    );
  }

  const budget = await reportBudget();

  return apiOk(
    estimateResponseSchema,
    describeEstimate(normalized.codePointCount, Math.max(0, budget.available)),
  );
});
