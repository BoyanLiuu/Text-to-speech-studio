import { parseMarks } from "@readalong/shared/reader";
import { beforeAll, describe, expect, it } from "vitest";
import { sayProvider } from "./say-provider.ts";
import type { SynthesisRequest } from "./provider.ts";

/**
 * The provider against the validator that will judge its output.
 *
 * `parseMarks` is what the reader runs on every recording, and its strictest
 * rule is text association: a mark whose byte range does not spell the word it
 * claims is a mark for a *different text*, and it is dropped as `TEXT_MISMATCH`.
 * Running the provider's own marks through it is therefore the one assertion
 * that matters here — it proves the offsets, the encoding and the segmentation
 * all agree, and no amount of inspecting the numbers by hand would.
 *
 * Skipped off macOS rather than mocked. A mock of `say` would assert that this
 * file can fake a WAV header, which is not a property anybody needs; the real
 * thing is the only way to find out whether frame counts become correct times.
 *
 * The skip is on the platform alone, not on `unavailableReason`. On a Mac
 * missing `afconvert` these run and fail, which is the wanted outcome — gating
 * the suite on the provider's own answer would let a broken toolchain report
 * itself as "nothing to test here".
 */

const request: SynthesisRequest = {
  // Short, because every word is a separate `say` invocation. Deliberately
  // includes an apostrophe and a comma: the segmenter keeps the apostrophe
  // inside the word and the comma outside it, and both choices are the kind
  // that produce an off-by-one in the byte offsets if they are wrong. Two
  // sentences, so the sentence-mark walk is exercised at all — with one it
  // passes without ever advancing its cursor.
  text: "Hello there, it's time. Then we go.",
  voiceId: "Samantha",
  languageCode: "en-US",
};

let unavailable: string | null = "not checked";

beforeAll(async () => {
  unavailable = await sayProvider.unavailableReason();
});

describe.runIf(process.platform === "darwin")("sayProvider", () => {
  it("reports itself available on this machine", () => {
    // If this fails the two below are skipped for the wrong reason, so it is
    // asserted rather than assumed.
    expect(unavailable).toBeNull();
  });

  it("produces marks the reader's validator accepts in full", async () => {
    const marks = await sayProvider.synthesizeMarks(request);

    const jsonl = marks.map((mark) => JSON.stringify(mark)).join("\n");
    const parsed = parseMarks(jsonl, request.text);

    // Every rejection counter at zero. Not `marks.length > 0`: a single
    // TEXT_MISMATCH is the failure this whole approach exists to prevent, and
    // it would otherwise pass as "most of them were fine".
    expect(parsed.rejections).toEqual({
      MALFORMED_LINE: 0,
      UNKNOWN_TYPE: 0,
      BAD_TIME: 0,
      BAD_RANGE: 0,
      OFFSET_NOT_A_BOUNDARY: 0,
      TEXT_MISMATCH: 0,
    });
    expect(parsed.marks).toHaveLength(marks.length);

    // The apostrophe stayed inside a word; the commas and full stops did not.
    const words = marks.filter((mark) => mark.type === "word");
    expect(words.map((mark) => mark.value)).toEqual([
      "Hello",
      "there",
      "it's",
      "time",
      "Then",
      "we",
      "go",
    ]);

    // One mark per sentence, each timed at its own first word rather than at
    // zero — the failure a single-sentence fixture cannot show, because the
    // first sentence starts at the first word either way.
    const sentences = marks.filter((mark) => mark.type === "sentence");
    expect(sentences.map((mark) => mark.value)).toEqual([
      "Hello there, it's time.",
      "Then we go.",
    ]);
    expect(sentences[0]?.time).toBe(words[0]?.time);
    expect(sentences[1]?.time).toBe(words[4]?.time);
    expect(sentences[1]?.time).toBeGreaterThan(0);

    // Measured, so each word begins after the one before it. Equal times would
    // mean the frame accumulation is not accumulating.
    const times = words.map((mark) => mark.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
  }, 60_000);

  it("produces audio whose length matches the marks it measured", async () => {
    const [audio, marks] = await Promise.all([
      sayProvider.synthesizeAudio(request),
      sayProvider.synthesizeMarks(request),
    ]);

    expect(audio.extension).toBe("m4a");
    expect(audio.bytes.byteLength).toBeGreaterThan(1_000);
    // `ftyp` at offset 4 — an actual MP4 container, not an empty file or a WAV
    // that was never encoded.
    expect(Buffer.from(audio.bytes).toString("ascii", 4, 8)).toBe("ftyp");

    // The two calls synthesize independently and must agree, because `say` is
    // deterministic for the same text and voice. The last word starts inside the
    // recording — the assertion that catches a duration measured from the wrong
    // buffer, which would otherwise look plausible.
    const last = marks.filter((mark) => mark.type === "word").at(-1);
    expect(last?.time).toBeLessThan(audio.durationMs);
  }, 90_000);
});
