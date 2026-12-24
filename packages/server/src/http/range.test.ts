import { describe, expect, it } from "vitest";
import { parseRange } from "./range.ts";

/**
 * The range header, including the form that is easy to get backwards.
 *
 * `bytes=-500` means the last 500 bytes. Reading it as "0 to 500" serves the
 * start of a recording to a player seeking its end, which sounds like a corrupt
 * file rather than a bug — so it has a test of its own rather than a comment.
 */

const SIZE = 1_000;

describe("parseRange", () => {
  it("treats a missing or unparseable header as the whole file", () => {
    expect(parseRange(null, SIZE)).toEqual({ kind: "whole" });
    expect(parseRange("rubbish", SIZE)).toEqual({ kind: "whole" });
    // Multiple ranges are deliberately unsupported, and RFC 9110 lets a server
    // ignore a range it does not understand rather than fail.
    expect(parseRange("bytes=0-99,200-299", SIZE)).toEqual({ kind: "whole" });
    expect(parseRange("items=0-99", SIZE)).toEqual({ kind: "whole" });
  });

  it("reads a closed range inclusively", () => {
    expect(parseRange("bytes=0-99", SIZE)).toEqual({
      kind: "partial",
      start: 0,
      end: 99,
    });
  });

  it("runs an open-ended range to the last byte", () => {
    expect(parseRange("bytes=900-", SIZE)).toEqual({
      kind: "partial",
      start: 900,
      end: 999,
    });
  });

  it("reads a suffix range as the LAST n bytes", () => {
    expect(parseRange("bytes=-500", SIZE)).toEqual({
      kind: "partial",
      start: 500,
      end: 999,
    });
    // Longer than the file: the whole of it, not a negative start.
    expect(parseRange("bytes=-5000", SIZE)).toEqual({
      kind: "partial",
      start: 0,
      end: 999,
    });
  });

  it("clamps an end past the last byte rather than refusing", () => {
    // Required by RFC 9110, and what a player sends when it does not yet know
    // the length.
    expect(parseRange("bytes=500-99999", SIZE)).toEqual({
      kind: "partial",
      start: 500,
      end: 999,
    });
  });

  it("refuses a start at or past the end", () => {
    expect(parseRange(`bytes=${SIZE}-`, SIZE)).toEqual({
      kind: "unsatisfiable",
    });
    expect(parseRange("bytes=2000-3000", SIZE)).toEqual({
      kind: "unsatisfiable",
    });
    expect(parseRange("bytes=-0", SIZE)).toEqual({ kind: "unsatisfiable" });
  });

  it("refuses any range over an empty file", () => {
    // Only reachable for a file truncated behind its row's back — the asset
    // table's CHECK forbids a zero-byte asset.
    expect(parseRange("bytes=0-10", 0)).toEqual({ kind: "unsatisfiable" });
  });
});
