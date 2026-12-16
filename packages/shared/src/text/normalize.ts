/**
 * Canonical text normalization.
 *
 * This is the foundation the rest of the product stands on, and the reason is
 * worth stating before the code: **a recording is bound to the exact bytes it
 * was synthesized from.** Speech marks address the text by UTF-8 byte offset,
 * so if the text the reader renders differs from the text Polly was given by so
 * much as a line ending, every highlight is in the wrong place. The snapshot
 * hash is what guarantees they are the same text, and this module is what
 * decides which bytes get hashed.
 *
 * Contract from FEATURE_ARCHITECTURE.md §2: strip leading BOM, CRLF/CR → LF,
 * NFC, trim outer whitespace, preserve internal whitespace, punctuation,
 * multilingual characters and ZWJ; reject malformed surrogate sequences and
 * forbidden controls; idempotent and versioned; count code points and UTF-8
 * bytes separately from JS UTF-16 length; never silently truncate.
 *
 * Pure functions, no host dependencies — not even `TextEncoder`. Hashing lives
 * in `./hash` because that genuinely needs WebCrypto.
 */

/**
 * Bump when the transformation changes. It is stored alongside every snapshot,
 * because a snapshot hashed under version 1 is not comparable to one hashed
 * under version 2 even for identical input — and a cache hit compares hashes.
 * ARCHITECTURE.md §7 makes `(document, hash, normalizationVersion)` unique for
 * exactly this reason.
 */
export const NORMALIZATION_VERSION = 1;

/* ------------------------------------------------------------- code points */

const BOM = 0xfeff;
const TAB = 0x09;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const DELETE = 0x7f;

/** Lone halves of a surrogate pair. A well-formed string contains none. */
const isSurrogate = (codePoint: number): boolean =>
  codePoint >= 0xd800 && codePoint <= 0xdfff;

/**
 * Control characters with no legitimate place in prose.
 *
 * Tab and line feed are allowed — they are the only structure this product's
 * plain text has. Carriage return is allowed on *input* and normalized away, so
 * it never survives to a snapshot.
 *
 * C1 (U+0080–U+009F) is rejected as well as C0. C1 bytes in text are almost
 * always a Windows-1252 payload mis-decoded as Latin-1, and the text is wrong
 * in ways normalization cannot fix. Rejecting loudly beats stripping silently:
 * "do not silently truncate" in §2 applies to dropping characters as much as to
 * cutting length.
 */
const isForbiddenControl = (codePoint: number): boolean => {
  if (codePoint === TAB || codePoint === LINE_FEED) return false;
  if (codePoint === CARRIAGE_RETURN) return false;
  if (codePoint < 0x20) return true;
  if (codePoint === DELETE) return true;
  return codePoint >= 0x80 && codePoint <= 0x9f;
};

/* ----------------------------------------------------------------- counting */

/**
 * Unicode code points — **not** `text.length`, which counts UTF-16 units and so
 * reports 2 for a single emoji and 1 for a lone surrogate.
 *
 * This is the number every limit and every character count in the UI is
 * expressed in, because it is the only one that matches what a person means by
 * "how long is this".
 */
export const countCodePoints = (text: string): number => {
  let count = 0;
  // Stepped by hand rather than `[...text].length`, which would allocate an
  // array of 100 000 strings just to read its length, and rather than a
  // `for…of` with an unused binding. A code point above U+FFFF occupies two
  // UTF-16 units — that gap is the whole reason this is not `text.length`.
  for (let index = 0; index < text.length; count += 1) {
    const codePoint = text.codePointAt(index);
    index += codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
  }
  return count;
};

/**
 * UTF-8 bytes, computed arithmetically rather than through `TextEncoder`.
 *
 * Two reasons: it keeps this package free of host globals, and it allocates
 * nothing — no encoded copy of a 100 000-character document, and no per-code-
 * point substring either, which is why this is indexed by hand like
 * `countCodePoints` above rather than written as a `for…of`.
 *
 * The byte count is what provider limits and the storage quota are expressed
 * in, and it is the unit speech-mark offsets use.
 */
export const countUtf8Bytes = (text: string): number => {
  let bytes = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index) ?? 0;
    if (codePoint < 0x80) bytes += 1;
    else if (codePoint < 0x800) bytes += 2;
    else if (codePoint < 0x10000) bytes += 3;
    else bytes += 4;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return bytes;
};

/* ---------------------------------------------------------------- the result */

export type NormalizationIssueCode = "LONE_SURROGATE" | "FORBIDDEN_CONTROL";

/**
 * `index` is a UTF-16 index into the **caller's original input**, so an editor
 * can put the cursor on the offending character. Deliberately not an index into
 * the normalized text — that text does not exist when the input is rejected.
 */
export type NormalizationIssue = {
  code: NormalizationIssueCode;
  index: number;
  codePoint: number;
};

export type TextMeasurements = {
  /** Unicode code points. The unit every user-facing limit uses. */
  codePointCount: number;
  /** UTF-8 bytes. The unit provider limits and mark offsets use. */
  utf8ByteCount: number;
  /** UTF-16 units — `text.length`. Carried only to make the gap visible. */
  utf16Length: number;
};

export type NormalizationResult =
  | ({ ok: true; text: string; version: number } & TextMeasurements)
  | { ok: false; issues: NormalizationIssue[] };

export const measure = (text: string): TextMeasurements => ({
  codePointCount: countCodePoints(text),
  utf8ByteCount: countUtf8Bytes(text),
  utf16Length: text.length,
});

/* ------------------------------------------------------------ normalization */

/**
 * Validate the input before transforming it, so reported indices point at what
 * the user actually typed.
 *
 * Every issue is collected rather than stopping at the first. A document pasted
 * from a bad source has many, and fixing them one error message at a time is
 * not a usable editor.
 */
const findIssues = (input: string): NormalizationIssue[] => {
  const issues: NormalizationIssue[] = [];
  let index = 0;

  for (const character of input) {
    const codePoint = character.codePointAt(0) ?? 0;

    if (isSurrogate(codePoint)) {
      issues.push({ code: "LONE_SURROGATE", index, codePoint });
    } else if (isForbiddenControl(codePoint)) {
      issues.push({ code: "FORBIDDEN_CONTROL", index, codePoint });
    }

    index += character.length;
  }

  return issues;
};

/**
 * The canonical form. **Idempotent**: normalizing a normalized string returns
 * it unchanged, which the test suite asserts over every fixture. Without that
 * property the snapshot hash is not stable, and a document could fail its own
 * cache lookup.
 *
 * Order matters and is not arbitrary:
 *
 *  1. **BOM first.** Only a *leading* U+FEFF is a byte-order mark; elsewhere it
 *     is a zero-width no-break space and part of the text. Stripping it before
 *     anything else is what makes "leading" well defined.
 *  2. **Every line terminator → LF**, with CRLF before CR. Doing CR first would
 *     turn CRLF into two line feeds and silently double every break in a
 *     Windows file. U+2028 and U+2029 are folded too: they are what PDF, Word
 *     and Illustrator exports use, and left alone they render as line breaks
 *     while the canonical text contains no LF — so the same document pasted
 *     from an LF source hashes differently and pays for a second synthesis.
 *  3. **NFC.** Composes `e` + combining acute into `é`, so text that looks
 *     identical hashes identically. This is the step that stops a macOS
 *     filename (NFD) and the same text typed on Windows (NFC) from being
 *     treated as two different documents.
 *  4. **Trim last.** NFC can compose characters at the edges, so trimming first
 *     could leave whitespace that composition then exposes.
 *
 * One documented asymmetry: JS `trim()` counts U+FEFF as whitespace, so a
 * U+FEFF at either *edge* is removed while an interior one is kept as text.
 * That is intended rather than tolerated — a byte-order mark is an artifact at
 * the start or the end of a file, and rejecting a document over an invisible
 * trailing character would be hostile. Both behaviours have golden fixtures.
 */
export const normalizeText = (input: string): NormalizationResult => {
  const issues = findIssues(input);
  if (issues.length > 0) return { ok: false, issues };

  let text = input;
  if (text.codePointAt(0) === BOM) text = text.slice(1);
  text = text
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .replace(/[\u2028\u2029]/gu, "\n");
  text = text.normalize("NFC");
  text = text.trim();

  return {
    ok: true,
    text,
    version: NORMALIZATION_VERSION,
    ...measure(text),
  };
};

/**
 * Human-readable issue, for the editor's warning list. Kept here rather than in
 * the UI so the wording cannot drift from the rule that produced it.
 */
export const describeIssue = (issue: NormalizationIssue): string => {
  const point = `U+${issue.codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  switch (issue.code) {
    case "LONE_SURROGATE":
      return `Incomplete character at position ${issue.index} (${point}). The text is damaged — usually a copy that was cut through an emoji or other non-Latin character.`;
    case "FORBIDDEN_CONTROL":
      return `Control character at position ${issue.index} (${point}). Remove it, or re-export the source as UTF-8.`;
  }
};
