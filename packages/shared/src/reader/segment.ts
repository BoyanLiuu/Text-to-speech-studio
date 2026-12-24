/**
 * Words and sentences as UTF-8 byte ranges over canonical text.
 *
 * The ranges a speech mark reports, computed from the text alone. Both sides of
 * the product need exactly these: the fixture provider assigns a measured time
 * to each range, and `parseMarks` later checks that every mark's range still
 * spells the word it claims — so a disagreement between the two definitions
 * surfaces as `TEXT_MISMATCH` and the recording silently loses its highlighting.
 *
 * `end` is exclusive, matching Polly's convention and `buildByteBoundaryMap`.
 *
 * ### Why this is not in the fixture tool any more
 *
 * `tools/reader-fixture/build.mjs` had the only copy, and the worker needs the
 * same one. The tool still has its own: it is a run-by-hand script with
 * committed outputs that predates this module, and rewriting a generator whose
 * artefacts are already in the repository is a risk with no payoff. What holds
 * the two together is `segment.fixture.test.ts`, which checks this module
 * against the committed `marks.jsonl` — the tool's actual output. If the copies
 * ever diverge, that test says so — it lives at
 * `apps/web/src/features/reader/segment-fixture.test.ts`, with the fixture it
 * reads, because this package carries no Node types.
 */

export type Segment = {
  readonly value: string;
  /** UTF-8 byte offset into the canonical text, inclusive. */
  readonly start: number;
  /** UTF-8 byte offset, exclusive. */
  readonly end: number;
};

/**
 * Declared, not pulled in via `lib: ["DOM"]`, exactly as `text/hash.ts` does it.
 * This package is browser-safe and carries neither DOM nor Node types; adding
 * either to type one global is how `node:fs` ends up in here later.
 */
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const encoder = new TextEncoder();

const byteLength = (value: string): number => encoder.encode(value).length;

/**
 * A cursor that converts UTF-16 match indices to UTF-8 byte offsets in one pass.
 *
 * The obvious version — `byteLength(text.slice(0, match.index))` per match — is
 * quadratic, because it re-encodes the whole prefix for every word. Measured
 * over 100 000 characters, which `TEXT.maxNormalizedCodePoints` permits and this
 * runs on once per stage: **196 ms against 12 ms**, same output. The worker does
 * this for every generation, so the 16× is paid per recording rather than once.
 *
 * Only valid for strictly increasing indices, which `matchAll` gives.
 */
const byteCursor = () => {
  let charIndex = 0;
  let byteIndex = 0;
  return (text: string, upTo: number): number => {
    byteIndex += byteLength(text.slice(charIndex, upTo));
    charIndex = upTo;
    return byteIndex;
  };
};

/**
 * Words, as the provider would report them.
 *
 * A word is a run of letters, digits, apostrophes and hyphens. Punctuation is
 * deliberately outside the range: a highlight that swallows the comma after a
 * word reads as an off-by-one even when the timing is exactly right.
 */
export const splitWords = (text: string): Segment[] => {
  const pattern = /[\p{Letter}\p{Number}][\p{Letter}\p{Number}'’-]*/gu;
  const segments: Segment[] = [];
  // `match.index` is a UTF-16 index and the offsets are bytes. The two differ
  // for any non-ASCII text, which is most of what this product is for.
  const byteAt = byteCursor();

  for (const match of text.matchAll(pattern)) {
    const start = byteAt(text, match.index);
    segments.push({
      value: match[0],
      start,
      end: start + byteLength(match[0]),
    });
  }

  return segments;
};

/**
 * Sentences, as byte ranges over the same text.
 *
 * Split on terminal punctuation or a line break. Nothing like a general
 * segmenter, and not even what a careful one would do — there is no whitespace
 * requirement after the punctuation, so "e.g." is three sentences. A heading with
 * no terminator is its own sentence.
 * The reader degrades gracefully — a wrong sentence boundary highlights the
 * wrong span, it does not break playback — which is the only reason a
 * segmenter this crude is acceptable here.
 */
export const splitSentences = (text: string): Segment[] => {
  const pattern = /[^.!?\n]+(?:[.!?]+|\n|$)/gu;
  const segments: Segment[] = [];
  const byteAt = byteCursor();

  for (const match of text.matchAll(pattern)) {
    const value = match[0].trim();
    if (value === "") continue;

    // Where the trimmed value actually starts, so leading whitespace is not
    // part of the range. `indexOf` on the first character rather than on the
    // whole value: the value may repeat inside the match, the first character
    // of it cannot start earlier than it does. `value` is non-empty by the
    // guard above, so the index is always found.
    const charStart = match.index + match[0].indexOf(value[0] as string);
    const start = byteAt(text, charStart);
    segments.push({
      value,
      start,
      end: start + byteLength(value),
    });
  }

  return segments;
};
