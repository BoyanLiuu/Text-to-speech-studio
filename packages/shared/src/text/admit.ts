import type { ApiErrorCode } from "../domain/index.ts";
import { TEXT } from "../limits/index.ts";
import { hashCanonicalText } from "./hash.ts";
import { countUtf8Bytes } from "./normalize.ts";
import {
  describeProblem,
  validateDraft,
  type DraftProblem,
} from "./validate.ts";

/**
 * Whether a submitted draft may be stored, and what it becomes if so.
 *
 * In `shared` because **both** implementations of `POST /documents` have to
 * answer identically: the mock service worker and the real route handler. Until
 * this existed the mock owned the whole sequence — byte ceiling, validation,
 * hash — and the real route was about to become a second copy of it, which is
 * how "refused identically by both" stops being true. The same argument that
 * moved `parseDocumentQuery` and the error-status maps here.
 *
 * It returns a *decision*, not a response. The two sides build HTTP differently
 * (`HttpResponse.json` against `Response.json`), and only the decision is shared.
 *
 * The order of the two guards is load-bearing and is the real server's order:
 *
 *  1. **The raw byte ceiling, before normalizing.** An oversize payload is
 *     refused without being decoded and composed first — that work is exactly
 *     what the guard exists to skip.
 *  2. **Then the draft rules**, which need the normalized text.
 *
 * Bytes, not `text.length`. Comparing UTF-16 units against a byte limit
 * under-enforces by up to 3×: a 600 000-character Japanese paste is roughly
 * 1.8 MB of UTF-8 and only 600 000 units, so it sailed past the guard, was fully
 * composed and scanned, and came back a 422 rather than a 413.
 *
 * Title **and** text. Measuring only the text left the title unbounded past this
 * point, so an oversize one was normalized and scanned before the length rule
 * caught it.
 */
export type DraftAdmission =
  | {
      readonly ok: true;
      readonly title: string;
      readonly canonicalText: string;
      readonly hash: string;
      readonly normalizationVersion: number;
      readonly codePointCount: number;
      readonly utf8ByteCount: number;
    }
  | {
      readonly ok: false;
      readonly code: Extract<
        ApiErrorCode,
        "PAYLOAD_TOO_LARGE" | "VALIDATION_FAILED"
      >;
      readonly message: string;
      readonly problems?: readonly DraftProblem[];
    };

export const admitDraft = async (
  title: string,
  text: string,
): Promise<DraftAdmission> => {
  const rawBytes = countUtf8Bytes(text) + countUtf8Bytes(title);
  if (rawBytes > TEXT.maxRawFileBytes) {
    return {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      message: `This text is over the ${(TEXT.maxRawFileBytes / 1024 / 1024).toFixed(0)} MB upload limit.`,
    };
  }

  const validation = validateDraft(title, text);
  if (!validation.ok) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: validation.problems.map(describeProblem).join(" "),
      problems: validation.problems,
    };
  }

  return {
    ok: true,
    title: validation.title,
    canonicalText: validation.text,
    // Computed from the *canonical* text, which is the only thing a hash of
    // "this document's text" can mean — and computed here rather than accepted
    // from a request body, per FEATURE_ARCHITECTURE §2.
    hash: await hashCanonicalText(validation.text),
    normalizationVersion: validation.normalizationVersion,
    codePointCount: validation.measurements.codePointCount,
    utf8ByteCount: validation.measurements.utf8ByteCount,
  };
};
