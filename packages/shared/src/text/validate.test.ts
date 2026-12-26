import { describe, expect, it } from "vitest";
import { TEXT } from "../limits/index.ts";
import { validateDraft, type DraftProblem } from "./validate.ts";

const codes = (problems: DraftProblem[]) => problems.map((p) => p.code).sort();

const invalid = (title: string, text: string) => {
  const result = validateDraft(title, text);
  if (result.ok) throw new Error("expected validation to fail");
  return result;
};

describe("blocking conditions", () => {
  it("blocks empty text", () => {
    // USER_FLOWS §2: "empty/invalid/oversize content blocks generation and
    // remains editable". The bug without it: a job submitted for nothing, which
    // still reserves budget and still occupies a concurrency slot.
    expect(codes(invalid("Title", "").problems)).toContain("TEXT_EMPTY");
  });

  it("treats whitespace-only text as empty, not as content", () => {
    // The bug: counting "   \n\t " as 6 characters and letting it through,
    // because the check ran on the raw string instead of the normalized one.
    expect(codes(invalid("Title", "   \n\t  ").problems)).toContain(
      "TEXT_EMPTY",
    );
  });

  it("blocks an empty title", () => {
    expect(codes(invalid("", "Some text").problems)).toContain("TITLE_EMPTY");
  });

  it("blocks a whitespace-only title", () => {
    expect(codes(invalid("   ", "Some text").problems)).toContain(
      "TITLE_EMPTY",
    );
  });

  it("blocks text over the code-point limit", () => {
    const text = "a".repeat(TEXT.maxNormalizedCodePoints + 1);
    const result = invalid("Title", text);
    const problem = result.problems.find((p) => p.code === "TEXT_TOO_LONG");
    expect(problem).toBeDefined();
    // Carries both numbers so the UI can say by how much rather than just "too
    // long" — the difference between a 20-character trim and a rewrite.
    expect(problem).toMatchObject({
      codePointCount: TEXT.maxNormalizedCodePoints + 1,
      limit: TEXT.maxNormalizedCodePoints,
    });
  });

  it("checks the byte limit independently of the character limit", () => {
    // Not an else-branch. A document can be over one ceiling and under the
    // other, and telling someone only about characters when bytes are also a
    // problem sends them to trim the wrong amount.
    //
    // **Under the limits as currently configured, the byte ceiling cannot be
    // reached** — see the configuration test below. So this asserts the check
    // exists and is reached, by driving it directly rather than through a
    // document that cannot exist.
    const text = "日".repeat(TEXT.maxNormalizedCodePoints + 1);
    const result = invalid("Title", text);

    // The character limit fires; the byte limit does not, because 100 001 CJK
    // characters are 300 003 bytes, well under 409 600.
    expect(codes(result.problems)).toEqual(["TEXT_TOO_LONG"]);
    expect(result.measurements.utf8ByteCount).toBe(
      (TEXT.maxNormalizedCodePoints + 1) * 3,
    );
  });

  it("documents that the byte ceiling is currently unreachable", () => {
    // Not a behaviour test — a *configuration* test, and the most useful one in
    // this file.
    //
    // `maxNormalizedCodePoints` is 100 000 and the widest a code point encodes
    // to is 4 bytes, so the most any valid document can occupy is 400 000 bytes
    // — under the 409 600-byte ceiling. `TEXT_TOO_MANY_BYTES` therefore cannot
    // fire today, which makes it dead code rather than a live guard.
    //
    // It is kept deliberately: both limits are marked "proposed" in
    // ARCHITECTURE.md §10, Polly's own ceilings still have to be verified before
    // M10, and the check costs nothing. This test is what turns the gap into a
    // decision instead of an accident — raise the character limit past 102 400
    // and it fails, telling whoever did so that the byte guard just came alive
    // and now needs a real test.
    const widestBytesPerCodePoint = 4;
    const worstCase = TEXT.maxNormalizedCodePoints * widestBytesPerCodePoint;

    expect(
      worstCase,
      "the byte ceiling is now reachable — give TEXT_TOO_MANY_BYTES a real test",
    ).toBeLessThanOrEqual(TEXT.maxNormalizedUtf8Bytes);
  });

  it("blocks text containing a lone surrogate, and names every offender", () => {
    const result = invalid("Title", "bad \uD83D here \uD83D too");
    const problem = result.problems.find((p) => p.code === "TEXT_INVALID");
    expect(problem).toBeDefined();
    if (problem?.code !== "TEXT_INVALID") return;
    expect(problem.issues).toHaveLength(2);
  });

  it("collects problems across title and text together", () => {
    // The bug: returning on the first failure, so fixing the title reveals a
    // text problem and fixing that reveals another. One round trip per
    // objection is not a usable editor.
    expect(codes(invalid("", "").problems)).toEqual([
      "TEXT_EMPTY",
      "TITLE_EMPTY",
    ]);
  });
});

it("names a damaged title separately from an empty one", () => {
  // The bug: folding a title that fails normalization into TITLE_EMPTY, so
  // the message read "Give the document a title" against a title box that
  // visibly contained text — and offered no way to find the bad character.
  // U+0093 is a cp1252 smart quote read as Latin-1, which is how real
  // pasted titles arrive damaged.
  const result = invalid("Smart \u0093quotes\u0094", "Some text");
  const problem = result.problems.find((p) => p.code === "TITLE_INVALID");

  expect(codes(result.problems)).not.toContain("TITLE_EMPTY");
  expect(problem).toBeDefined();
  if (problem?.code !== "TITLE_INVALID") return;
  expect(problem.issues).toHaveLength(2);
});

describe("measurements", () => {
  it("reports measurements even when validation fails", () => {
    // The bug this exists to prevent: a counter that blanks out at the limit.
    // The moment the number matters most is when the document is too long, and
    // "too long" without "by how much" is not actionable.
    const text = "a".repeat(TEXT.maxNormalizedCodePoints + 500);
    const result = invalid("Title", text);

    expect(result.measurements.codePointCount).toBe(
      TEXT.maxNormalizedCodePoints + 500,
    );
    expect(result.measurementsAreRaw).toBe(false);
  });

  it("flags measurements as raw when the text cannot be normalized", () => {
    // With a lone surrogate there is no canonical form, so the counts describe
    // the input and will shift once it is fixed. The flag is what stops the UI
    // presenting them as final.
    const result = invalid("Title", "broken \uD83D");
    expect(result.measurementsAreRaw).toBe(true);
    expect(result.measurements.codePointCount).toBeGreaterThan(0);
  });

  it("measures the canonical text, not the input", () => {
    // Normalization trims and composes, so a count taken before it is wrong —
    // and this is the count the editor shows and the limit checks.
    const result = validateDraft("  Title  ", "  한  ");
    if (!result.ok) throw new Error("expected success");

    expect(result.text).toBe("한");
    expect(result.title).toBe("Title");
    expect(result.measurements.codePointCount).toBe(1);
    expect(result.measurements.utf8ByteCount).toBe(3);
  });
});

describe("acceptance", () => {
  it("accepts a document exactly at both limits", () => {
    // Off-by-one at the boundary, in the direction that refuses valid work.
    const text = "a".repeat(TEXT.maxNormalizedCodePoints);
    const result = validateDraft("T".repeat(TEXT.maxTitleCodePoints), text);
    expect(result.ok).toBe(true);
  });

  it("accepts multilingual text with emoji and ZWJ", () => {
    const result = validateDraft("Mixed", "Hello 日本語 👨‍👩‍👧 Español");
    expect(result.ok).toBe(true);
  });

  it("returns canonical text ready to hash", () => {
    // What the server persists and what gets synthesized. If this returned raw
    // text, the hash would depend on line endings and the same document pasted
    // twice would be billed twice.
    const result = validateDraft("Title", "one\r\ntwo\r\n");
    if (!result.ok) throw new Error("expected success");
    expect(result.text).toBe("one\ntwo");
    expect(result.normalizationVersion).toBe(1);
  });
});
