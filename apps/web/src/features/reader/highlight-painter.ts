import { findParagraphAt, type Paragraph } from "@readalong/shared/reader";

/**
 * Paints the word and sentence highlights through the CSS Custom Highlight API.
 *
 * The reason this is not React is the requirement it exists to meet:
 * FEATURE_ARCHITECTURE.md §5 targets "zero playback-driven document renders",
 * and wrapping the active word in a `<span>` means React reconciles the
 * paragraph on every word — sixty times a second at the limit, over a document
 * of up to 100,000 characters. The Highlight API paints ranges *over* text that
 * never changes, so the document mounts once and is never touched again.
 *
 * Two highlights, not one, because §5 asks for separately toggleable word and
 * sentence highlighting: a reader following along wants the sentence, and a
 * reader checking a word wants the word, and merging them loses the distinction.
 */

const WORD_HIGHLIGHT = "readalong-word";
const SENTENCE_HIGHLIGHT = "readalong-sentence";

type HighlightRegistry = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
};

type CssWithHighlights = {
  highlights?: HighlightRegistry;
};

/**
 * Whether the browser can paint highlights at all.
 *
 * Feature-detected rather than assumed: Firefox shipped this well after Chrome
 * and Safari, and §5 requires a "graceful no-highlight mode" rather than a
 * reader that throws. Playback and seeking do not depend on it.
 */
export const supportsHighlights = (): boolean =>
  typeof CSS !== "undefined" &&
  (CSS as unknown as CssWithHighlights).highlights !== undefined &&
  typeof Highlight !== "undefined";

const registry = (): HighlightRegistry | null =>
  supportsHighlights()
    ? ((CSS as unknown as CssWithHighlights).highlights ?? null)
    : null;

/**
 * A snapshot range resolved to a DOM range, or `null`.
 *
 * Each paragraph renders as one `<p>` holding exactly one text node, so the
 * mapping is a subtraction — but only after finding *which* paragraph, because
 * the snapshot's blank lines are not in the DOM at all. A range that would span
 * two paragraphs is refused rather than clamped: it means the marks and the
 * rendered text disagree, and painting half of it would hide that.
 */
export const resolveRange = (
  paragraphs: readonly Paragraph[],
  elements: readonly (HTMLElement | null)[],
  startIndex: number,
  endIndex: number,
): Range | null => {
  const which = findParagraphAt(paragraphs, startIndex);
  if (which === -1) return null;

  const paragraph = paragraphs[which];
  // A mark that runs past its paragraph's end spans a separator, which no
  // single DOM range can express.
  if (endIndex > paragraph.endIndex) return null;

  const element = elements[which];
  const node = element?.firstChild;
  if (node === undefined || node === null || node.nodeType !== Node.TEXT_NODE) {
    return null;
  }

  const length = node.textContent?.length ?? 0;
  const from = startIndex - paragraph.startIndex;
  const to = endIndex - paragraph.startIndex;
  if (from < 0 || to > length) return null;

  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  return range;
};

/**
 * A `Highlight` with its stacking order stated.
 *
 * The two highlights overlap on every word — the word range is inside the
 * sentence range — and without a priority the winner is *registration order*,
 * which is insertion-ordered in the registry. That order depends on which
 * highlight happened to be set first, so after a seek that cleared one of them
 * the sentence could paint over the word. The reader is looking for the word.
 */
const withPriority = (range: Range, priority: number): unknown => {
  const highlight = new Highlight(range) as Highlight & { priority: number };
  highlight.priority = priority;
  return highlight;
};

export type PaintTargets = {
  readonly word: Range | null;
  readonly sentence: Range | null;
};

/**
 * Replace both highlights.
 *
 * `set` with a fresh `Highlight` rather than mutating the existing one: a
 * `Highlight` is a set of ranges, and adding without clearing accumulates every
 * word the reader has passed — a document that gradually highlights itself
 * entirely, which is how this goes wrong when it goes wrong.
 */
export const paint = (targets: PaintTargets): void => {
  const highlights = registry();
  if (highlights === null) return;

  if (targets.word === null) highlights.delete(WORD_HIGHLIGHT);
  else highlights.set(WORD_HIGHLIGHT, withPriority(targets.word, 2));

  if (targets.sentence === null) highlights.delete(SENTENCE_HIGHLIGHT);
  else highlights.set(SENTENCE_HIGHLIGHT, withPriority(targets.sentence, 1));
};

/** Remove both. Called on unmount, on seek before repaint, and on error. */
export const clearHighlights = (): void => {
  const highlights = registry();
  if (highlights === null) return;
  highlights.delete(WORD_HIGHLIGHT);
  highlights.delete(SENTENCE_HIGHLIGHT);
};
