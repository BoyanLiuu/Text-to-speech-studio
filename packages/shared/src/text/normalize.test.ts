import { describe, expect, it } from "vitest";
import {
  NORMALIZATION_VERSION,
  countCodePoints,
  countUtf8Bytes,
  normalizeText,
  type NormalizationResult,
} from "./normalize.ts";

const ok = (result: NormalizationResult) => {
  if (!result.ok) {
    throw new Error(
      `expected normalization to succeed, got: ${result.issues
        .map((issue) => `${issue.code}@${issue.index}`)
        .join(", ")}`,
    );
  }
  return result;
};

/**
 * Golden fixtures, as FEATURE_ARCHITECTURE.md §2 requires. Each one is a real
 * case that reaches this function from a real source, with the input written as
 * explicit escapes so the test file itself cannot be "fixed" by an editor
 * normalizing it on save — which would quietly delete the thing under test.
 */
const GOLDEN: ReadonlyArray<{
  name: string;
  input: string;
  expected: string;
  why: string;
}> = [
  {
    name: "leading BOM",
    input: "﻿Hello",
    expected: "Hello",
    why: "Every Windows text editor writes one. Left in place it becomes an invisible first character that shifts every byte offset by three.",
  },
  {
    name: "interior U+FEFF is text, not a BOM",
    input: "Hel﻿lo",
    expected: "Hel﻿lo",
    why: "Only a leading U+FEFF is a byte-order mark; elsewhere it is a zero-width no-break space and part of the document.",
  },
  {
    name: "CRLF line endings",
    input: "one\r\ntwo\r\nthree",
    expected: "one\ntwo\nthree",
    why: "A Windows file. Converting CR before CRLF would double every break.",
  },
  {
    name: "bare CR line endings",
    input: "one\rtwo",
    expected: "one\ntwo",
    why: "Classic Mac OS, and some clipboard sources.",
  },
  {
    name: "mixed CRLF and LF",
    input: "one\r\ntwo\nthree\r\n",
    expected: "one\ntwo\nthree",
    why: "A file edited on two platforms. Trailing break is trimmed.",
  },
  {
    name: "U+2028 LINE SEPARATOR folds to LF",
    input: "one two",
    expected: "one\ntwo",
    why: "What PDF, Word and Illustrator exports use for a line break. Left alone it renders as a break while the canonical text contains no LF, so the same document pasted from an LF source hashes differently and pays for a second synthesis.",
  },
  {
    name: "U+2029 PARAGRAPH SEPARATOR folds to LF",
    input: "one two",
    expected: "one\ntwo",
    why: "Same source, same failure. Folded rather than rejected because it is a legitimate line terminator, not a control character.",
  },
  {
    name: "trailing BOM is stripped, interior is not",
    input: "Hel﻿lo﻿",
    expected: "Hel﻿lo",
    why: "The documented asymmetry: JS trim() counts U+FEFF as whitespace, so an edge one goes and an interior one stays. Intended — a byte-order mark is an artifact at either end of a file, and rejecting a document over an invisible trailing character would be hostile. Asserted so the behaviour is deliberate rather than accidental.",
  },
  {
    name: "NFD composes to NFC",
    input: "café",
    expected: "café",
    why: "macOS filenames and some keyboards produce NFD. Visually identical to NFC, so without this the same text hashes two different ways and misses its own cache.",
  },
  {
    name: "Korean NFD composes",
    input: "한",
    expected: "한",
    why: "Hangul jamo compose into a syllable. Three code points become one, so this also proves the counts follow normalization rather than input.",
  },
  {
    name: "outer whitespace trimmed, interior preserved",
    input: "  \n first   second\n\n third \n ",
    expected: "first   second\n\n third",
    why: "Leading and trailing go; the double space, the blank line and the indent on the third line are the author's and stay.",
  },
  {
    name: "tabs survive",
    input: "name\tvalue",
    expected: "name\tvalue",
    why: "Tab is one of only two structural characters plain text has here.",
  },
  {
    name: "emoji with ZWJ sequence",
    input: "family 👨‍👩‍👧",
    expected: "family 👨‍👩‍👧",
    why: "§2 names ZWJ as must-preserve. Stripping it shatters one glyph into three people.",
  },
  {
    name: "multilingual text passes through",
    input: "English, Español, 日本語, العربية, Ελληνικά",
    expected: "English, Español, 日本語, العربية, Ελληνικά",
    why: "The product is for language learners; non-Latin text is the normal case, not an edge case.",
  },
  {
    name: "non-breaking space is outer whitespace",
    input: " text ",
    expected: "text",
    why: "JS `trim()` treats NBSP as whitespace. Documented here because it is surprising, and because an NBSP at the edge of a paste is common.",
  },
  {
    name: "empty input",
    input: "",
    expected: "",
    why: "The editor calls this on every keystroke, starting from empty.",
  },
  {
    name: "whitespace-only input collapses to empty",
    input: "   \n\t  ",
    expected: "",
    why: "Generation must reject this as empty rather than as 7 characters.",
  },
];

describe("golden fixtures", () => {
  GOLDEN.forEach(({ name, input, expected, why }) => {
    it(name, () => {
      expect(ok(normalizeText(input)).text, why).toBe(expected);
    });
  });

  it("is idempotent over every fixture", () => {
    // The property the snapshot hash depends on. Without it, normalizing an
    // already-canonical document could produce different bytes, so a document
    // would fail its own cache lookup and pay for synthesis it already had.
    GOLDEN.forEach(({ name, input }) => {
      const once = ok(normalizeText(input)).text;
      const twice = ok(normalizeText(once)).text;
      expect(twice, `${name} is not idempotent`).toBe(once);
    });
  });

  it("reports the version it normalized under", () => {
    // Stored with every snapshot: a hash from version 1 is not comparable to one
    // from version 2 even for identical input, and cache hits compare hashes.
    expect(ok(normalizeText("text")).version).toBe(NORMALIZATION_VERSION);
  });
});

describe("rejection", () => {
  it("rejects a NUL byte", () => {
    const result = normalizeText("before\u0000after");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      { code: "FORBIDDEN_CONTROL", index: 6, codePoint: 0 },
    ]);
  });

  it("rejects a lone surrogate", () => {
    // The bug: a copy cut through an emoji, or a substring taken with
    // `slice()` on UTF-16 indices. The text is damaged, and `TextEncoder`
    // silently replaces it with U+FFFD — so without this check the document
    // would be synthesized with a replacement character in it.
    const result = normalizeText("broken \uD83D end");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      { code: "LONE_SURROGATE", index: 7, codePoint: 0xd83d },
    ]);
  });

  it("rejects C1 controls from a mis-decoded Windows-1252 paste", () => {
    // U+0093 and U+0094 are what cp1252 smart quotes become when read as
    // Latin-1. The text is already wrong; normalization cannot fix it, and
    // stripping the bytes would hide that from the author.
    const result = normalizeText("He said \u0093hello\u0094");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.codePoint)).toEqual([0x93, 0x94]);
  });

  it("collects every issue rather than stopping at the first", () => {
    // A document pasted from a bad source has many. Fixing them one error
    // message per attempt is not a usable editor.
    const result = normalizeText("a\u0000b\u0001c\u0002d");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(3);
  });

  it("reports indices into the original input", () => {
    // So the editor can put the cursor on the offending character. An index
    // into the normalized text would be useless — that text does not exist
    // when the input is rejected.
    const result = normalizeText("😀\u0000");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The emoji occupies two UTF-16 units, so the NUL is at index 2, not 1.
    expect(result.issues[0]).toEqual({
      code: "FORBIDDEN_CONTROL",
      index: 2,
      codePoint: 0,
    });
  });

  it("accepts tab, line feed and carriage return", () => {
    // CR is legal on input and normalized away; the other two survive. If any
    // were treated as forbidden, every Windows file would be rejected outright.
    expect(normalizeText("a\tb\nc\r\nd").ok).toBe(true);
  });
});

describe("counting", () => {
  it("counts code points, not UTF-16 units", () => {
    // The bug `text.length` causes: an emoji is two UTF-16 units, so a
    // character counter reports double for emoji-heavy text and a length limit
    // rejects a document that is within it.
    const emoji = "😀";
    expect(emoji.length).toBe(2);
    expect(countCodePoints(emoji)).toBe(1);
    expect(countCodePoints("café")).toBe(4);
    expect(countCodePoints("日本語")).toBe(3);
  });

  it("counts UTF-8 bytes across all four encoding widths", () => {
    // Speech-mark offsets and provider limits are both in UTF-8 bytes, and
    // nothing about a JS string tells you that number.
    expect(countUtf8Bytes("a")).toBe(1); // ASCII
    expect(countUtf8Bytes("é")).toBe(2); // Latin-1 supplement
    expect(countUtf8Bytes("日")).toBe(3); // CJK
    expect(countUtf8Bytes("😀")).toBe(4); // astral plane
    expect(countUtf8Bytes("a é 日 😀")).toBe(1 + 1 + 2 + 1 + 3 + 1 + 4);
  });

  it("reports all three measurements, and they genuinely differ", () => {
    // Carried together so the gap is visible at the call site. For this string
    // they are 5, 14 and 6 — three different answers to "how long is it", and
    // using the wrong one is how offsets end up misaligned.
    const result = ok(normalizeText("日本語 😀"));
    expect(result.codePointCount).toBe(3 + 1 + 1);
    expect(result.utf8ByteCount).toBe(3 + 3 + 3 + 1 + 4);
    // Three CJK units, one space, and two for the surrogate pair.
    expect(result.utf16Length).toBe(3 + 1 + 2);
  });

  it("measures the normalized text, not the input", () => {
    // Three jamo compose to one syllable. A count taken before normalization
    // would be wrong by two, and it is the count the UI shows and the limit
    // checks.
    const result = ok(normalizeText("한"));
    expect(result.codePointCount).toBe(1);
    expect(result.utf8ByteCount).toBe(3);
  });
});
