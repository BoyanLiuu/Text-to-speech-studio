/**
 * Whether the view should move to keep up, and by how much.
 *
 * Separated from the DOM so the decision can be tested with numbers instead of
 * a browser. The rule from FEATURE_ARCHITECTURE.md §5 is narrow and easy to get
 * wrong in the generous direction: auto-follow "scrolls only active sentence
 * outside comfortable viewport". Scrolling on every sentence — the obvious
 * reading — drags the page under someone who is following along perfectly well,
 * which is the behaviour people turn off and never turn back on.
 */

export type FollowViewport = {
  /** Where the sentence begins, relative to the top of the viewport. */
  readonly sentenceTop: number;
  readonly viewportHeight: number;
  /**
   * Pixels of viewport covered by fixed chrome at the bottom.
   *
   * The player is `fixed … bottom-0` and about 150px tall, so part of what
   * `window.innerHeight` reports is not readable. Without subtracting it the
   * band's lower edge sat *behind* the player on a short viewport — a sentence
   * starting at 300px of a 400px screen was judged comfortable while completely
   * hidden, and was never scrolled into view.
   */
  readonly bottomInset?: number;
};

/**
 * The band a sentence may *begin* in without the page moving.
 *
 * Generous at the bottom because text is read downwards: a sentence that has
 * just become active is usually below the middle, and pulling it up to centre
 * would move the page constantly. Tight at the top because a sentence above the
 * band has been scrolled past, which means the reader is looking somewhere else.
 *
 * Only the sentence's *start* is tested. A sentence longer than the band — a
 * paragraph-length one — is being read from its first word, so the first word
 * being comfortable is the whole question; scrolling to fit all of it would push
 * the part being read off the top.
 */
const COMFORTABLE_TOP = 0.12;
const COMFORTABLE_BOTTOM = 0.78;
/** Where a sentence is placed when the view does move. */
const TARGET = 0.3;

/**
 * Pixels to scroll by, or 0 to stay put.
 *
 * A delta rather than an absolute position, so the caller need not know how the
 * document is scrolled, and so "do not move" is a number rather than a null
 * every caller has to branch on.
 */
export const followDelta = ({
  sentenceTop,
  viewportHeight,
  bottomInset = 0,
}: FollowViewport): number => {
  // The readable height, which is the only height this decision is about.
  const readable = viewportHeight - Math.max(0, bottomInset);
  if (readable <= 0) return 0;

  const top = readable * COMFORTABLE_TOP;
  const bottom = readable * COMFORTABLE_BOTTOM;
  if (sentenceTop >= top && sentenceTop <= bottom) return 0;

  return Math.round(sentenceTop - readable * TARGET);
};
