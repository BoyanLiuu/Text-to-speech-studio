/**
 * The two comparison keys a library search and sort are defined by.
 *
 * These exist because M05 moved the library query into SQL, and two of
 * `query.ts`'s rules have no faithful SQL equivalent:
 *
 *  - Search folds case **and** accents, so "cafe" finds "café". Postgres can get
 *    close with `lower()` and the `unaccent` extension, and close is the wrong
 *    target: a filter that matches in the browser and not on the server, for one
 *    title in a thousand, is a bug nobody reproduces.
 *  - Title sort is `localeCompare(…, { sensitivity: "base", numeric: true })` —
 *    accent- and case-blind, with digit runs compared as numbers so "Chapter 2"
 *    precedes "Chapter 10". That needs an ICU collation with numeric ordering,
 *    and the database has 853 ICU collations without `und-u-kn-true` among them.
 *
 * So the key is computed once, by this code, and stored beside the row. SQL then
 * compares bytes and cannot disagree with the browser, because neither is
 * interpreting anything — it is the same argument `text/hash.ts` makes for the
 * snapshot hash, applied to ordering.
 *
 * The cost is explicit: these columns are **derived data that nothing
 * recomputes**. A title changed without rewriting its keys leaves a document
 * findable under its old name and sorted in its old place. Writing them is the
 * document repository's job and belongs in the same statement as the title.
 */

/**
 * Case- and accent-insensitive comparison key.
 *
 * NFD splits a letter from its combining marks; stripping the marks is what
 * makes "cafe" match "café" — without it a multilingual library can only be
 * searched by typing the accents, which is exactly the audience this is for.
 * `toLocaleLowerCase` rather than `toLowerCase` so Turkish dotless i behaves.
 */
export const searchKey = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

/**
 * How wide a digit run is padded to before it is compared as text.
 *
 * Ten covers every chapter, part and version number a document title plausibly
 * carries. A longer run is left alone rather than truncated — see below.
 */
const DIGIT_FIELD_WIDTH = 10;

/**
 * Sort key reproducing `localeCompare(…, { sensitivity: "base", numeric: true })`.
 *
 * Two transformations, in this order:
 *
 *  1. `searchKey`, which is what `sensitivity: "base"` means — accents and case
 *     ignored, so "Ångström" sorts with "Angstrom" rather than after "Z".
 *  2. Every run of digits left-padded with zeros to a fixed width, which is what
 *     `numeric: true` means. "chapter 2" becomes "chapter 0000000002" and now
 *     sorts before "chapter 0000000010" under a plain byte comparison.
 *
 * A digit run longer than the field is padded to its own length instead of being
 * truncated, so a 20-digit number still compares correctly against another
 * 20-digit number. It can mis-order against a *shorter* run — a deliberate
 * limit, since the alternative is a key whose width is unbounded, and no
 * document title contains an eleven-digit number.
 */
export const titleSortKey = (title: string): string =>
  searchKey(title).replace(/\d+/gu, (digits) =>
    digits.padStart(Math.max(DIGIT_FIELD_WIDTH, digits.length), "0"),
  );
