import { TEXT } from "../limits/index.ts";

/**
 * A title taken from the text itself.
 *
 * The title used to be a required field you had to fill before the app would
 * accept your text, which is friction in the one place there should be none: a
 * paste already carries its own name most of the time — an article's first line,
 * a chapter heading — and inventing one is a decision nobody wants to make
 * before hearing anything.
 *
 * So this derives a *default*. It is not authoritative and never overwrites what
 * someone typed; the editor stops deriving the moment the title is edited by
 * hand. The validation that a title exists stays exactly as it was, because the
 * stored record still needs one.
 */

/** Markdown heading markers, list bullets and blockquote marks. */
const LEADING_MARKUP = /^\s*(?:#{1,6}\s+|[-*+]\s+|>\s+|\d+[.)]\s+)/;

/**
 * Where to cut a long first line.
 *
 * Shorter than the stored limit on purpose. A 200-character title is legal and
 * unreadable in a library row, and a derived one should look like a name rather
 * than like the opening of the text — if the first line is a whole paragraph,
 * the first few words of it are a better guess than all of it.
 */
const DERIVED_LIMIT = 80;

export const deriveTitle = (text: string): string => {
  const firstLine = text
    .split("\n")
    .map((line) => line.replace(LEADING_MARKUP, "").trim())
    .find((line) => line.length > 0);

  if (firstLine === undefined) return "";

  const points = [...firstLine];
  if (points.length <= DERIVED_LIMIT) return firstLine;

  // Cut at a word boundary inside the limit, so the result reads as a truncated
  // phrase rather than a severed word. Falling back to a hard cut covers text
  // with no spaces at all — a long URL, or a language that does not use them.
  const cut = points.slice(0, DERIVED_LIMIT).join("");
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > DERIVED_LIMIT / 2 ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
};

export const TITLE_LIMITS = {
  derivedCodePoints: DERIVED_LIMIT,
  storedCodePoints: TEXT.maxTitleCodePoints,
} as const;
