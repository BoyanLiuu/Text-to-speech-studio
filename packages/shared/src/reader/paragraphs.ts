/**
 * The snapshot, split into the paragraphs the reader renders.
 *
 * The reason this is not a one-line `split("\n\n")` is the thing
 * FEATURE_ARCHITECTURE.md §5 warns about: "accounting explicitly for paragraph
 * separators (DOM textContent concatenation is not sufficient)". A mark's
 * offsets address the *snapshot*, including its blank lines. The DOM contains
 * the paragraphs and not the blank lines between them. Concatenating the
 * rendered text therefore produces a string whose indices drift further from the
 * snapshot's with every paragraph — invisibly, and only in the second half of a
 * document, which is how it survives a cursory test.
 *
 * So each paragraph carries the range it occupies *in the snapshot*, and the
 * separators are simply absent from any paragraph. Resolving a mark means
 * finding the paragraph whose range contains it and subtracting that
 * paragraph's start.
 */

export type Paragraph = {
  readonly text: string;
  /** UTF-16 index of the first character, in the snapshot. */
  readonly startIndex: number;
  /** UTF-16 index one past the last character, in the snapshot. */
  readonly endIndex: number;
};

/**
 * Split on blank lines, keeping every paragraph's position in the original.
 *
 * A "blank line" is one or more newlines with only whitespace between them.
 * Runs of them collapse into one break, because a snapshot that round-tripped
 * through an editor can carry three, and rendering two empty paragraphs would
 * put a gap in the text that the author did not write.
 */
export const splitParagraphs = (snapshot: string): Paragraph[] => {
  const paragraphs: Paragraph[] = [];
  // A paragraph is a run of characters containing no blank line.
  const pattern = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
  for (const match of snapshot.matchAll(pattern)) {
    const text = match[0];
    paragraphs.push({
      text,
      startIndex: match.index,
      endIndex: match.index + text.length,
    });
  }
  return paragraphs;
};

/**
 * Which paragraph holds a snapshot index, or -1.
 *
 * Binary search, because click-to-seek resolves a caret position on every click
 * and auto-follow resolves the active sentence on every change of it. Returns -1
 * for an index that falls in a separator, which is a real answer: the blank line
 * between two paragraphs belongs to neither.
 */
export const findParagraphAt = (
  paragraphs: readonly Paragraph[],
  utf16Index: number,
): number => {
  let low = 0;
  let high = paragraphs.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const paragraph = paragraphs[mid];
    if (utf16Index < paragraph.startIndex) high = mid - 1;
    else if (utf16Index >= paragraph.endIndex) low = mid + 1;
    else return mid;
  }
  return -1;
};
