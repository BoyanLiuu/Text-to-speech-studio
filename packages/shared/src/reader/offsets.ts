/**
 * UTF-8 byte offsets to UTF-16 indices.
 *
 * A provider reports mark positions as counts of **bytes**; a browser indexes
 * strings in **UTF-16 code units**. For "A — B" those are different numbers for
 * the same place: the em dash is three bytes and one unit. Every highlight
 * depends on resolving one into the other exactly, and FEATURE_ARCHITECTURE.md
 * §5 is explicit that "UTF-8 byte offsets are not JS indices".
 *
 * Two properties this module is built around:
 *
 *  - **Only boundaries map.** A byte offset that lands *inside* a multi-byte
 *    character does not name a position in the string, and there is no
 *    defensible answer to give for it. It is rejected rather than rounded,
 *    because rounding produces a highlight that is quietly one character out —
 *    the failure that is worse than no highlight at all.
 *  - **End offsets are exclusive**, matching the provider's convention. The
 *    end of the text is therefore a valid boundary, which is why the map has
 *    one more entry than the text has characters.
 */

/**
 * A byte-offset → UTF-16-index lookup for one exact text.
 *
 * Deliberately not a `Map`: the keys are a dense-ish integer range, and a typed
 * array indexed by byte offset answers in one load instead of a hash. `UNMAPPED`
 * marks a byte that is interior to a character.
 *
 * §5 says to release this after converting, and callers do — it costs four
 * bytes per byte of text, which for a 100,000-character document is the largest
 * allocation in the reader and is needed only while the marks are compiled.
 */
export const UNMAPPED = 0xffffffff;

export type ByteBoundaryMap = {
  /** Indexed by byte offset; `UNMAPPED` where the offset is interior. */
  readonly toUtf16: Uint32Array;
  /** Total UTF-8 bytes, so an end-of-text offset can be recognized. */
  readonly byteLength: number;
};

/**
 * UTF-8 bytes for one code point, by arithmetic.
 *
 * Not `TextEncoder`: encoding each code point separately would allocate a
 * `Uint8Array` per character, and the map is built over texts of up to 100,000
 * of them. The thresholds are the UTF-8 encoding's own, and
 * FEATURE_ARCHITECTURE.md §5 describes the algorithm in exactly these terms —
 * "iterating code points, accumulating UTF-8 bytes and UTF-16 units".
 */
const utf8Length = (codePoint: string): number => {
  const value = codePoint.codePointAt(0) ?? 0;
  if (value < 0x80) return 1;
  if (value < 0x800) return 2;
  if (value < 0x10000) return 3;
  return 4;
};

/**
 * Walk the text, accumulating both counts.
 *
 * Iterating with `for...of` yields whole code points, so a surrogate pair is one
 * step of two UTF-16 units — the case a loop over `text[i]` gets wrong and that
 * no ASCII test would catch.
 */
export const buildByteBoundaryMap = (text: string): ByteBoundaryMap => {
  // Two passes: the first only to size the array. Growing a typed array means
  // reallocating and copying, and the length is cheap to know up front.
  let byteLength = 0;
  for (const codePoint of text) byteLength += utf8Length(codePoint);

  const toUtf16 = new Uint32Array(byteLength + 1).fill(UNMAPPED);
  let byteOffset = 0;
  let utf16Index = 0;
  for (const codePoint of text) {
    toUtf16[byteOffset] = utf16Index;
    byteOffset += utf8Length(codePoint);
    // `.length` of a code point is 1 or 2 — a surrogate pair is two units, and
    // this is the line a loop over `text[i]` gets wrong.
    utf16Index += codePoint.length;
  }
  // The end of the text is a boundary: an exclusive end offset names it.
  toUtf16[byteOffset] = utf16Index;

  return { toUtf16, byteLength };
};

/**
 * Resolve one byte offset, or `null` if it is not a character boundary.
 *
 * `null` rather than a thrown error or a clamped number, because an unusable
 * offset is a routine fact about a mark file rather than a programming mistake,
 * and §5 requires that invalid timing "degrades safely to audio-only" instead of
 * taking the reader down.
 */
export const toUtf16Index = (
  map: ByteBoundaryMap,
  byteOffset: number,
): number | null => {
  if (
    !Number.isInteger(byteOffset) ||
    byteOffset < 0 ||
    byteOffset > map.byteLength
  ) {
    return null;
  }
  const index = map.toUtf16[byteOffset];
  return index === UNMAPPED ? null : index;
};
