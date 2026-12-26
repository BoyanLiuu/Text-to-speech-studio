import { describe, expect, it } from "vitest";
import { buildByteBoundaryMap, toUtf16Index, UNMAPPED } from "./offsets.ts";
import { followDelta } from "./follow.ts";
import { findParagraphAt, splitParagraphs } from "./paragraphs.ts";
import {
  compileMarks,
  findActiveIndex,
  findIndexAtOffset,
  parseMarks,
} from "./marks.ts";

/**
 * The arithmetic the reader is built on. Every bug in here is invisible in
 * English and obvious in anything else, which is why most of these cases are
 * not English.
 */

/** A host global; the package targets ES2022 and declares DOM types nowhere. */
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const mark = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    time: 0,
    type: "word",
    start: 0,
    end: 1,
    value: "a",
    ...over,
  });

describe("buildByteBoundaryMap", () => {
  it("maps ASCII one to one", () => {
    const map = buildByteBoundaryMap("abc");
    expect([...map.toUtf16]).toEqual([0, 1, 2, 3]);
    expect(map.byteLength).toBe(3);
  });

  it("maps past a three-byte character", () => {
    // "—" is one character, one UTF-16 unit, three UTF-8 bytes. The character
    // after it is at byte 4 and index 2 — the single most common off-by-two in
    // this problem.
    const map = buildByteBoundaryMap("a—b");
    expect(toUtf16Index(map, 0)).toBe(0);
    expect(toUtf16Index(map, 1)).toBe(1);
    expect(toUtf16Index(map, 4)).toBe(2);
    expect(toUtf16Index(map, 5)).toBe(3);
  });

  it("counts a surrogate pair as two UTF-16 units and four bytes", () => {
    // The case a `for (let i = 0; i < text.length; i++)` loop gets wrong: one
    // code point, two units. Everything after it shifts by two, not one.
    const map = buildByteBoundaryMap("a😀b");
    expect("a😀b".length).toBe(4);
    expect(toUtf16Index(map, 1)).toBe(1);
    expect(toUtf16Index(map, 5)).toBe(3);
    expect(toUtf16Index(map, 6)).toBe(4);
  });

  it("refuses an offset inside a character", () => {
    const map = buildByteBoundaryMap("a—b");
    // Bytes 2 and 3 are the em dash's continuation bytes. They name no position.
    expect(toUtf16Index(map, 2)).toBeNull();
    expect(toUtf16Index(map, 3)).toBeNull();
    expect(map.toUtf16[2]).toBe(UNMAPPED);
  });

  it("treats the end of the text as a boundary and nothing past it", () => {
    // An exclusive end offset names the end, so it must map. One byte further
    // must not, or a mark running off the end would silently clamp.
    const map = buildByteBoundaryMap("ab");
    expect(toUtf16Index(map, 2)).toBe(2);
    expect(toUtf16Index(map, 3)).toBeNull();
  });

  it("refuses a negative or fractional offset", () => {
    const map = buildByteBoundaryMap("ab");
    expect(toUtf16Index(map, -1)).toBeNull();
    expect(toUtf16Index(map, 1.5)).toBeNull();
  });

  it("counts the same bytes TextEncoder would", () => {
    // The byte lengths are computed arithmetically rather than by encoding, to
    // avoid an allocation per character over a 100,000-character text. That is
    // only safe if it agrees with the platform encoder on every width.
    const encoder = new TextEncoder();
    for (const sample of [
      "",
      "plain ascii",
      "a—b",
      "日本語のテキスト",
      "a😀b🎧",
      "mixed: é — 日 😀 z",
    ]) {
      expect(buildByteBoundaryMap(sample).byteLength).toBe(
        encoder.encode(sample).length,
      );
    }
  });

  it("maps every boundary of a mixed-width text", () => {
    // One character of each UTF-8 width in one string, checked end to end:
    // "a" 1 byte, "é" 2, "—" 3, "😀" 4.
    const text = "aé—😀z";
    const map = buildByteBoundaryMap(text);
    expect(map.byteLength).toBe(11);
    expect(toUtf16Index(map, 0)).toBe(0); // a
    expect(toUtf16Index(map, 1)).toBe(1); // é
    expect(toUtf16Index(map, 3)).toBe(2); // —
    expect(toUtf16Index(map, 6)).toBe(3); // 😀
    expect(toUtf16Index(map, 10)).toBe(5); // z, past two UTF-16 units
    expect(toUtf16Index(map, 11)).toBe(6); // end
    // Every other offset is interior to a character.
    for (const interior of [2, 4, 5, 7, 8, 9]) {
      expect(toUtf16Index(map, interior)).toBeNull();
    }
  });

  it("maps an empty text's only boundary", () => {
    const map = buildByteBoundaryMap("");
    expect(toUtf16Index(map, 0)).toBe(0);
    expect(toUtf16Index(map, 1)).toBeNull();
  });
});

describe("parseMarks", () => {
  it("keeps a mark whose bytes spell what it claims", () => {
    const text = "hello world";
    const { marks, rejections } = parseMarks(
      mark({ start: 6, end: 11, value: "world" }),
      text,
    );
    expect(marks).toHaveLength(1);
    expect(marks[0].value).toBe("world");
    expect(Object.values(rejections).every((count) => count === 0)).toBe(true);
  });

  it("rejects a mark whose bytes spell something else", () => {
    // The check that catches marks belonging to a different text. Everything
    // else about this mark is well formed, which is exactly the danger: it
    // would highlight the wrong five characters with total confidence.
    const { marks, rejections } = parseMarks(
      mark({ start: 0, end: 5, value: "world" }),
      "hello world",
    );
    expect(marks).toHaveLength(0);
    expect(rejections.TEXT_MISMATCH).toBe(1);
  });

  it("resolves offsets past a multi-byte character", () => {
    // "a — b": the word "b" is at bytes 6..7 and indices 4..5. A reader that
    // used the byte offsets directly would highlight the space.
    const text = "a — b";
    const { marks } = parseMarks(mark({ start: 6, end: 7, value: "b" }), text);
    expect(marks).toHaveLength(1);
  });

  it("rejects an offset interior to a character", () => {
    const { rejections } = parseMarks(
      mark({ start: 2, end: 4, value: "x" }),
      "a—b",
    );
    expect(rejections.OFFSET_NOT_A_BOUNDARY).toBe(1);
  });

  it("drops one bad mark without losing the file", () => {
    // §5 degrades per mark, not per recording. A single corrupt line must not
    // cost the other 195.
    const text = "hello world";
    const jsonl = [
      mark({ start: 0, end: 5, value: "hello" }),
      "{ not json",
      mark({ time: 500, start: 6, end: 11, value: "world" }),
    ].join("\n");
    const { marks, rejections } = parseMarks(jsonl, text);
    expect(marks).toHaveLength(2);
    expect(rejections.MALFORMED_LINE).toBe(1);
  });

  it("ignores a viseme line rather than counting it as damage", () => {
    const { marks, rejections } = parseMarks(
      [
        mark({ start: 0, end: 5, value: "hello" }),
        JSON.stringify({ time: 0, type: "viseme", value: "k" }),
      ].join("\n"),
      "hello world",
    );
    expect(marks).toHaveLength(1);
    expect(Object.values(rejections).every((count) => count === 0)).toBe(true);
  });

  it("rejects a zero-width or inverted range", () => {
    const text = "hello";
    expect(
      parseMarks(mark({ start: 2, end: 2, value: "" }), text).rejections
        .BAD_RANGE,
    ).toBe(1);
    expect(
      parseMarks(mark({ start: 3, end: 1, value: "x" }), text).rejections
        .BAD_RANGE,
    ).toBe(1);
  });

  it("rejects a negative or non-integer time", () => {
    const text = "hello";
    expect(
      parseMarks(mark({ time: -1, end: 5, value: "hello" }), text).rejections
        .BAD_TIME,
    ).toBe(1);
    expect(
      parseMarks(mark({ time: 1.5, end: 5, value: "hello" }), text).rejections
        .BAD_TIME,
    ).toBe(1);
  });
});

describe("compileMarks", () => {
  const text = "one two three";
  const jsonl = [
    JSON.stringify({
      time: 0,
      type: "sentence",
      start: 0,
      end: 13,
      value: text,
    }),
    JSON.stringify({ time: 0, type: "word", start: 0, end: 3, value: "one" }),
    JSON.stringify({ time: 400, type: "word", start: 4, end: 7, value: "two" }),
    JSON.stringify({
      time: 900,
      type: "word",
      start: 8,
      end: 13,
      value: "three",
    }),
  ].join("\n");

  it("separates the two kinds into their own tracks", () => {
    const compiled = compileMarks(jsonl, text);
    expect(compiled.word.count).toBe(3);
    expect(compiled.sentence.count).toBe(1);
  });

  it("stores UTF-16 indices, not the byte offsets it was given", () => {
    // The conversion is the point of compiling. "a — b" has its "b" at byte 6
    // and index 4; a track holding 6 would highlight the wrong character.
    const spaced = "a — b";
    const compiled = compileMarks(
      JSON.stringify({ time: 0, type: "word", start: 6, end: 7, value: "b" }),
      spaced,
    );
    expect(compiled.word.startIndex[0]).toBe(4);
    expect(compiled.word.endIndex[0]).toBe(5);
    expect(spaced.slice(4, 5)).toBe("b");
  });

  it("orders a track by time regardless of the file's order", () => {
    const shuffled = [
      JSON.stringify({
        time: 900,
        type: "word",
        start: 8,
        end: 13,
        value: "three",
      }),
      JSON.stringify({ time: 0, type: "word", start: 0, end: 3, value: "one" }),
      JSON.stringify({
        time: 400,
        type: "word",
        start: 4,
        end: 7,
        value: "two",
      }),
    ].join("\n");
    expect([...compileMarks(shuffled, text).word.timeMs]).toEqual([
      0, 400, 900,
    ]);
  });
});

describe("findActiveIndex", () => {
  const text = "one two three";
  const track = compileMarks(
    [
      JSON.stringify({ time: 0, type: "word", start: 0, end: 3, value: "one" }),
      JSON.stringify({
        time: 400,
        type: "word",
        start: 4,
        end: 7,
        value: "two",
      }),
      JSON.stringify({
        time: 900,
        type: "word",
        start: 8,
        end: 13,
        value: "three",
      }),
    ].join("\n"),
    text,
  ).word;

  it("finds the mark that began exactly now", () => {
    expect(findActiveIndex(track, 400)).toBe(1);
  });

  it("holds the previous mark between marks", () => {
    // The highlight stays on a word until the next one starts. Returning -1 or
    // advancing early is a flicker on every frame between marks.
    expect(findActiveIndex(track, 399)).toBe(0);
    expect(findActiveIndex(track, 899)).toBe(1);
  });

  it("holds the last mark past the end", () => {
    expect(findActiveIndex(track, 60_000)).toBe(2);
  });

  it("returns -1 before the first mark", () => {
    const late = compileMarks(
      JSON.stringify({
        time: 500,
        type: "word",
        start: 0,
        end: 3,
        value: "one",
      }),
      text,
    ).word;
    expect(findActiveIndex(late, 499)).toBe(-1);
    expect(findActiveIndex(late, 500)).toBe(0);
  });

  it("returns -1 for an empty track", () => {
    expect(findActiveIndex(compileMarks("", text).word, 0)).toBe(-1);
  });

  it("takes the last of several marks sharing a timestamp", () => {
    // Equal times are real — the fixture's first word and its sentence share
    // one. A search that stopped at the first match would pick an earlier mark
    // and hold it for the whole run of ties.
    const tied = compileMarks(
      [
        JSON.stringify({
          time: 100,
          type: "word",
          start: 0,
          end: 3,
          value: "one",
        }),
        JSON.stringify({
          time: 100,
          type: "word",
          start: 4,
          end: 7,
          value: "two",
        }),
        JSON.stringify({
          time: 100,
          type: "word",
          start: 8,
          end: 13,
          value: "three",
        }),
      ].join("\n"),
      text,
    ).word;
    expect(findActiveIndex(tied, 100)).toBe(2);
  });

  it("agrees with a linear scan across a long track", () => {
    // The binary search exists for speed, so its only job is to return what the
    // obvious loop would. Checked at every boundary and either side of it.
    const long = Array.from({ length: 500 }, (_unused, index) =>
      JSON.stringify({
        time: index * 7,
        type: "word",
        start: 0,
        end: 3,
        value: "one",
      }),
    ).join("\n");
    const track500 = compileMarks(long, text).word;
    const scan = (timeMs: number) => {
      let last = -1;
      for (let index = 0; index < track500.count; index += 1) {
        if (track500.timeMs[index] <= timeMs) last = index;
      }
      return last;
    };
    for (let timeMs = -1; timeMs <= 500 * 7; timeMs += 1) {
      expect(findActiveIndex(track500, timeMs)).toBe(scan(timeMs));
    }
  });
});

describe("findIndexAtOffset", () => {
  const text = "one two three";
  const track = compileMarks(
    [
      JSON.stringify({ time: 0, type: "word", start: 0, end: 3, value: "one" }),
      JSON.stringify({
        time: 400,
        type: "word",
        start: 4,
        end: 7,
        value: "two",
      }),
      JSON.stringify({
        time: 900,
        type: "word",
        start: 8,
        end: 13,
        value: "three",
      }),
    ].join("\n"),
    text,
  ).word;

  it("finds the mark covering a caret position", () => {
    expect(findIndexAtOffset(track, 5)).toBe(1);
  });

  it("treats the end index as exclusive", () => {
    // Clicking the space after "one" is not clicking "one". An inclusive end
    // would seek to the previous word from the gap between two words.
    expect(findIndexAtOffset(track, 2)).toBe(0);
    expect(findIndexAtOffset(track, 3)).toBe(-1);
    expect(findIndexAtOffset(track, 4)).toBe(1);
  });

  it("returns -1 outside every mark", () => {
    expect(findIndexAtOffset(track, 99)).toBe(-1);
  });
});

describe("splitParagraphs", () => {
  it("keeps each paragraph's position in the snapshot", () => {
    const snapshot = "One.\n\nTwo.\n\nThree.";
    const paragraphs = splitParagraphs(snapshot);
    expect(paragraphs.map((p) => p.text)).toEqual(["One.", "Two.", "Three."]);
    expect(paragraphs.map((p) => p.startIndex)).toEqual([0, 6, 12]);
    expect(
      snapshot.slice(paragraphs[2].startIndex, paragraphs[2].endIndex),
    ).toBe("Three.");
  });

  it("leaves a gap where the separator was", () => {
    // The whole reason this module exists. Concatenating the rendered
    // paragraphs gives "One.Two." — in which "Two." starts at 4, not 6 — so
    // every mark in the second paragraph would resolve two characters early,
    // and every mark in the tenth would be eighteen early.
    const snapshot = "One.\n\nTwo.";
    const paragraphs = splitParagraphs(snapshot);
    const concatenated = paragraphs.map((p) => p.text).join("");
    expect(concatenated.indexOf("Two.")).toBe(4);
    expect(paragraphs[1].startIndex).toBe(6);
  });

  it("collapses a run of blank lines into one break", () => {
    const paragraphs = splitParagraphs("One.\n\n\n\nTwo.");
    expect(paragraphs.map((p) => p.text)).toEqual(["One.", "Two."]);
    expect(paragraphs[1].startIndex).toBe(8);
  });

  it("keeps a single newline inside a paragraph", () => {
    // A wrapped line is one paragraph. Splitting on every newline would break
    // a hard-wrapped snapshot into fragments and put a gap at each one.
    const paragraphs = splitParagraphs("One\nstill one.\n\nTwo.");
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].text).toBe("One\nstill one.");
  });

  it("handles no paragraphs and no separators", () => {
    expect(splitParagraphs("")).toEqual([]);
    expect(splitParagraphs("\n\n\n")).toEqual([]);
    expect(splitParagraphs("just one").map((p) => p.endIndex)).toEqual([8]);
  });

  it("covers the real fixture end to end", () => {
    // Every paragraph's recorded range must still slice its own text out of the
    // snapshot. This is the invariant the reader's DOM mapping depends on.
    const snapshot = "A.\n\nB — b.\n\nC 😀 c.\n\nD.";
    for (const paragraph of splitParagraphs(snapshot)) {
      expect(snapshot.slice(paragraph.startIndex, paragraph.endIndex)).toBe(
        paragraph.text,
      );
    }
  });
});

describe("findParagraphAt", () => {
  const snapshot = "One.\n\nTwo.\n\nThree.";
  const paragraphs = splitParagraphs(snapshot);

  it("finds the paragraph holding an index", () => {
    expect(findParagraphAt(paragraphs, 0)).toBe(0);
    expect(findParagraphAt(paragraphs, 7)).toBe(1);
    expect(findParagraphAt(paragraphs, 17)).toBe(2);
  });

  it("returns -1 inside a separator", () => {
    // The blank line belongs to no paragraph, and saying so is better than
    // rounding to a neighbour: a click there should seek nowhere.
    expect(findParagraphAt(paragraphs, 4)).toBe(-1);
    expect(findParagraphAt(paragraphs, 5)).toBe(-1);
  });

  it("returns -1 past the end and for no paragraphs", () => {
    expect(findParagraphAt(paragraphs, 999)).toBe(-1);
    expect(findParagraphAt([], 0)).toBe(-1);
  });

  it("agrees with a linear scan at every index", () => {
    const scan = (index: number) =>
      paragraphs.findIndex((p) => index >= p.startIndex && index < p.endIndex);
    for (let index = -1; index <= snapshot.length + 1; index += 1) {
      expect(findParagraphAt(paragraphs, index)).toBe(scan(index));
    }
  });
});

describe("followDelta", () => {
  const viewportHeight = 1000;

  it("stays put while the sentence begins inside the comfortable band", () => {
    // The case that matters most: a reader following along does not want the
    // page moving under them on every sentence.
    for (const sentenceTop of [120, 300, 500, 780]) {
      expect(followDelta({ sentenceTop, viewportHeight })).toBe(0);
    }
  });

  it("pulls a sentence up when it starts below the band", () => {
    const delta = followDelta({ sentenceTop: 900, viewportHeight });
    expect(delta).toBeGreaterThan(0);
    // Lands at the target, not at the top: 900 - 300.
    expect(delta).toBe(600);
  });

  it("pulls a sentence down when it has been scrolled past", () => {
    // Negative, because the page scrolls back up. Reaching this means the
    // reader is looking somewhere above the audio.
    expect(followDelta({ sentenceTop: -200, viewportHeight })).toBe(-500);
  });

  it("ignores a sentence longer than the band", () => {
    // Only the start is tested. A paragraph-length sentence beginning
    // comfortably is being read from its first word; scrolling to fit all of it
    // would push that word off the top.
    expect(followDelta({ sentenceTop: 200, viewportHeight })).toBe(0);
  });

  it("does nothing without a viewport", () => {
    // Server render, or a hidden element. Dividing by zero here would produce a
    // NaN scroll, which silently does nothing and looks like a logic bug.
    expect(followDelta({ sentenceTop: 500, viewportHeight: 0 })).toBe(0);
  });

  it("is symmetric about its own band edges", () => {
    // The boundaries are inclusive on both sides, so a sentence sitting exactly
    // on an edge does not oscillate between moving and not moving as the page
    // settles a pixel either way.
    expect(followDelta({ sentenceTop: 120, viewportHeight })).toBe(0);
    expect(followDelta({ sentenceTop: 119, viewportHeight })).not.toBe(0);
    expect(followDelta({ sentenceTop: 780, viewportHeight })).toBe(0);
    expect(followDelta({ sentenceTop: 781, viewportHeight })).not.toBe(0);
  });
});

describe("followDelta with fixed chrome", () => {
  it("measures the band against readable height, not window height", () => {
    // The player is fixed to the bottom and about 150px tall, so part of what
    // `innerHeight` reports is not readable. A sentence at 300px of a 400px
    // viewport was judged comfortable while sitting entirely behind the player,
    // and so was never scrolled into view.
    const hidden = { sentenceTop: 300, viewportHeight: 400, bottomInset: 150 };
    expect(followDelta(hidden)).not.toBe(0);
    // Without the inset the same position looks fine, which is the bug.
    expect(followDelta({ sentenceTop: 300, viewportHeight: 400 })).toBe(0);
  });

  it("targets a position inside the readable area", () => {
    // 30% of 250 readable pixels, not of 400.
    expect(
      followDelta({ sentenceTop: 300, viewportHeight: 400, bottomInset: 150 }),
    ).toBe(225);
  });

  it("does nothing when chrome covers the whole viewport", () => {
    // Nothing is readable, so no scroll position is better than another.
    expect(
      followDelta({ sentenceTop: 100, viewportHeight: 150, bottomInset: 150 }),
    ).toBe(0);
  });

  it("ignores a negative inset", () => {
    expect(
      followDelta({ sentenceTop: 500, viewportHeight: 1000, bottomInset: -50 }),
    ).toBe(followDelta({ sentenceTop: 500, viewportHeight: 1000 }));
  });
});
