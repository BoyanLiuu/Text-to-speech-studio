/**
 * Whether a draft may be saved, and if not, why.
 *
 * **One definition, two callers.** The editor calls this on every change to
 * decide whether the save button is enabled and what to show; the server calls
 * it before persisting anything. If the two disagreed, the editor would accept
 * a document the server then rejects for a reason the editor never mentioned —
 * which is the worst version of a validation bug, because the user has already
 * done the work.
 *
 * It is deliberately not expressed as a Zod schema. The rules are about
 * *normalized* text — code points after NFC, UTF-8 bytes, rejected controls —
 * and none of that is a property of the string Zod receives.
 *
 * Sources: FEATURE_ARCHITECTURE.md §2, ARCHITECTURE.md §10, USER_FLOWS.md §2
 * ("empty/invalid/oversize content blocks generation and remains editable").
 */

import { TEXT } from "../limits/index.ts";
import {
  measure,
  normalizeText,
  type NormalizationIssue,
  type TextMeasurements,
} from "./normalize.ts";

export type DraftProblem =
  /** Nothing to synthesize. Whitespace-only counts as empty. */
  | { code: "TEXT_EMPTY" }
  /** Over the code-point ceiling. Carries both numbers so the UI can say by how much. */
  | { code: "TEXT_TOO_LONG"; codePointCount: number; limit: number }
  /** Over the UTF-8 byte ceiling, which multilingual text reaches first. */
  | { code: "TEXT_TOO_MANY_BYTES"; utf8ByteCount: number; limit: number }
  /** Lone surrogates or forbidden controls. Carries every offender. */
  | { code: "TEXT_INVALID"; issues: NormalizationIssue[] }
  | { code: "TITLE_EMPTY" }
  | { code: "TITLE_TOO_LONG"; codePointCount: number; limit: number }
  /** Same class of damage as `TEXT_INVALID`, reported separately so the message can point at the title. */
  | { code: "TITLE_INVALID"; issues: NormalizationIssue[] };

/**
 * Measurements are on **both** branches, not only success.
 *
 * The editor shows a live character count, and the moment it matters most is
 * when the document is over the limit — a counter that blanks out on failure
 * tells someone their text is too long while hiding by how much. Validation has
 * to measure in order to check the limits, so the number always exists; putting
 * it outside the union is what stops a caller reaching for a zero.
 */
export type DraftValidation = { measurements: TextMeasurements } & (
  | {
      ok: true;
      /** Canonical text — what gets hashed, stored and synthesized. */
      text: string;
      title: string;
      normalizationVersion: number;
    }
  | {
      ok: false;
      problems: DraftProblem[];
      /**
       * True when the text could not be normalized at all, so `measurements`
       * describe the raw input rather than canonical text. The counts are then
       * approximate — normalization would compose and trim — and the UI should
       * not present them as final.
       */
      measurementsAreRaw: boolean;
    }
);

/**
 * Validate a title and a body of raw editor text together.
 *
 * Every problem is collected rather than returning the first. The editor shows
 * them as a list, and a person fixing a 100 000-character paste should not have
 * to resubmit to discover the next objection.
 *
 * Note which numbers are checked: code points **after** normalization, not
 * `text.length`. A paste that is 101 000 UTF-16 units of Hangul jamo is well
 * inside the limit once composed, and rejecting it on the raw length would be
 * wrong in the direction the user cannot work around.
 */
export const validateDraft = (
  rawTitle: string,
  rawText: string,
): DraftValidation => {
  const problems: DraftProblem[] = [];

  const normalizedText = normalizeText(rawText);
  const normalizedTitle = normalizeText(rawTitle);

  if (!normalizedText.ok) {
    problems.push({ code: "TEXT_INVALID", issues: normalizedText.issues });
  } else {
    if (normalizedText.codePointCount === 0) {
      problems.push({ code: "TEXT_EMPTY" });
    }
    if (normalizedText.codePointCount > TEXT.maxNormalizedCodePoints) {
      problems.push({
        code: "TEXT_TOO_LONG",
        codePointCount: normalizedText.codePointCount,
        limit: TEXT.maxNormalizedCodePoints,
      });
    }
    // Checked independently of the code-point limit, not as an else-branch:
    // multilingual text hits the byte ceiling first — 100 000 CJK code points
    // are 300 000 bytes — so a document can be within one limit and over the
    // other, and the UI has to say which.
    if (normalizedText.utf8ByteCount > TEXT.maxNormalizedUtf8Bytes) {
      problems.push({
        code: "TEXT_TOO_MANY_BYTES",
        utf8ByteCount: normalizedText.utf8ByteCount,
        limit: TEXT.maxNormalizedUtf8Bytes,
      });
    }
  }

  // A title that fails normalization gets its own code rather than being
  // folded into TITLE_EMPTY. Collapsing them produced a message — "Give the
  // document a title" — shown against a title box that visibly contains text,
  // with nothing to say which character was the problem. The text field already
  // reports positions for the same class of damage; the title now does too.
  const title = normalizedTitle.ok ? normalizedTitle.text : "";
  if (!normalizedTitle.ok) {
    problems.push({ code: "TITLE_INVALID", issues: normalizedTitle.issues });
  } else if (title.length === 0) {
    problems.push({ code: "TITLE_EMPTY" });
  } else if (normalizedTitle.codePointCount > TEXT.maxTitleCodePoints) {
    problems.push({
      code: "TITLE_TOO_LONG",
      codePointCount: normalizedTitle.codePointCount,
      limit: TEXT.maxTitleCodePoints,
    });
  }

  const measurements: TextMeasurements = normalizedText.ok
    ? {
        codePointCount: normalizedText.codePointCount,
        utf8ByteCount: normalizedText.utf8ByteCount,
        utf16Length: normalizedText.utf16Length,
      }
    : // No canonical form exists, so measure the raw input. Flagged below as
      // raw, because these counts will shift once the offending characters are
      // removed and normalization can run.
      measure(rawText);

  if (problems.length > 0 || !normalizedText.ok) {
    return {
      ok: false,
      problems,
      measurementsAreRaw: !normalizedText.ok,
      measurements,
    };
  }

  return {
    ok: true,
    text: normalizedText.text,
    title,
    normalizationVersion: normalizedText.version,
    measurements,
  };
};

/**
 * The problems that are a *title's*, for a request that carries no text.
 *
 * A rename validates through `validateDraft` so a title the editor would refuse
 * cannot be set by a PATCH — but that function needs text, so callers hand it a
 * stand-in and must then ignore everything the stand-in caused. Both
 * implementations did that with their own `startsWith("TITLE_")`, which is a
 * small rule in two places; this is the one place.
 */
export const titleProblemsOf = (
  problems: readonly DraftProblem[],
): DraftProblem[] =>
  problems.filter((problem) => problem.code.startsWith("TITLE_"));

/**
 * The mirror of the above: a *text's* problems, for a request carrying no title.
 *
 * Editing a document's text validates the same way a rename does, with the
 * stand-in on the other side — a placeholder title, whose problems are then not
 * this request's to report. Writing it as its own function rather than inlining
 * `startsWith("TEXT_")` for the one caller, because that is precisely the small
 * rule in two places the comment above was written about.
 */
export const textProblemsOf = (
  problems: readonly DraftProblem[],
): DraftProblem[] =>
  problems.filter((problem) => problem.code.startsWith("TEXT_"));

/** Message for one problem. Here so the server and the editor word it alike. */
export const describeProblem = (problem: DraftProblem): string => {
  switch (problem.code) {
    case "TEXT_EMPTY":
      return "Add some text to read.";
    case "TEXT_TOO_LONG":
      return `${problem.codePointCount.toLocaleString()} characters is over the ${problem.limit.toLocaleString()} limit. Split it into shorter documents.`;
    case "TEXT_TOO_MANY_BYTES":
      return `This text needs ${problem.utf8ByteCount.toLocaleString()} bytes, over the ${problem.limit.toLocaleString()} limit. Non-Latin characters take up to four bytes each, so this can happen well before the character limit.`;
    case "TEXT_INVALID":
      return `The text contains ${problem.issues.length} character${problem.issues.length === 1 ? "" : "s"} that cannot be synthesized.`;
    case "TITLE_EMPTY":
      return "Give the document a title.";
    case "TITLE_TOO_LONG":
      return `The title is ${problem.codePointCount} characters, over the ${problem.limit} limit.`;
    case "TITLE_INVALID":
      return `The title contains ${problem.issues.length} character${problem.issues.length === 1 ? "" : "s"} that cannot be synthesized.`;
  }
};

/** Issues carried by a problem, for a UI that lists their positions. */
export const problemIssues = (
  problem: DraftProblem,
): readonly NormalizationIssue[] =>
  problem.code === "TEXT_INVALID" || problem.code === "TITLE_INVALID"
    ? problem.issues
    : [];
