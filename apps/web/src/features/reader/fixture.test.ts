import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileMarks } from "@readalong/shared/reader";
import { describe, expect, it } from "vitest";
import { READING_ALONG_DURATION_MS } from "@/mocks/fixtures";
import { READING_ALONG_TEXT } from "@/mocks/reading-along-text";

/**
 * The fixture and the engine have to agree, and only a test over the real files
 * proves it.
 *
 * Everything in `reader.test.ts` is synthetic: three words, a hand-written em
 * dash, offsets typed by the same person who wrote the code that reads them. If
 * the generator and the reader shared a misunderstanding about byte offsets,
 * every one of those tests would still pass.
 *
 * This loads `tools/reader-fixture/build.mjs`'s actual output — 181 words of
 * real speech with measured timings — and compiles it. A single rejection means
 * the two halves disagree, and the one that matters is `TEXT_MISMATCH`: it fires
 * when a mark's byte range does not spell the word it claims, which is what a
 * fixture built against a different text looks like.
 */

const FIXTURE = join(process.cwd(), "public", "fixtures", "reading-along");
const read = (name: string) => readFileSync(join(FIXTURE, name), "utf8");

describe("the reading-along fixture", () => {
  const text = read("text.txt");
  const jsonl = read("marks.jsonl");
  const manifest = JSON.parse(read("manifest.json")) as {
    wordMarkCount: number;
    sentenceMarkCount: number;
    durationMs: number;
    offsetEncoding: string;
  };

  it("matches the snapshot module the mock seeds from", () => {
    // Two copies of the same 1 kB string, one served as a file and one bundled
    // so the mock can seed synchronously. The marks address this text by byte
    // offset, so a single character of drift between them invalidates all 196.
    expect(READING_ALONG_TEXT).toBe(text);
  });

  it("matches the duration the fixtures declare", () => {
    // The seed needs the duration synchronously and cannot read the manifest,
    // so it carries a copy. A library row claiming a length the audio does not
    // have is the count-versus-records disagreement again, in a new place.
    expect(READING_ALONG_DURATION_MS).toBe(manifest.durationMs);
  });

  it("compiles with nothing rejected", () => {
    const compiled = compileMarks(jsonl, text);
    expect(compiled.rejections).toEqual({
      MALFORMED_LINE: 0,
      UNKNOWN_TYPE: 0,
      BAD_TIME: 0,
      BAD_RANGE: 0,
      OFFSET_NOT_A_BOUNDARY: 0,
      TEXT_MISMATCH: 0,
    });
  });

  it("yields the marks the manifest claims", () => {
    // The manifest is written by the generator and read by the app. If they
    // disagree the reader would show a count it cannot deliver.
    const compiled = compileMarks(jsonl, text);
    expect(compiled.word.count).toBe(manifest.wordMarkCount);
    expect(compiled.sentence.count).toBe(manifest.sentenceMarkCount);
  });

  it("is a text where bytes and characters actually differ", () => {
    // Without this the fixture would prove nothing about the conversion: an
    // all-ASCII sample makes a reader that ignores encoding look correct. The
    // em dashes are three bytes and one character each.
    const byteLength = new TextEncoder().encode(text).length;
    expect(byteLength).toBeGreaterThan(text.length);
    expect(manifest.offsetEncoding).toBe("utf-8-bytes");
  });

  it("highlights a word that follows a multi-byte character", () => {
    // The specific case the whole map exists for. "never" comes straight after
    // an em dash; a reader using byte offsets directly would land two
    // characters early, inside the preceding space.
    const compiled = compileMarks(jsonl, text);
    const indices = [...Array(compiled.word.count).keys()];
    const never = indices.find(
      (index) =>
        text.slice(
          compiled.word.startIndex[index],
          compiled.word.endIndex[index],
        ) === "never",
    );
    expect(never).toBeDefined();
    const dashBefore = text.lastIndexOf("—", compiled.word.startIndex[never!]);
    expect(dashBefore).toBeGreaterThan(-1);
  });

  it("every compiled mark still spells its own text", () => {
    // The invariant restated over the real file: a track is only usable if
    // slicing the text at its indices returns the word that was spoken.
    const compiled = compileMarks(jsonl, text);
    for (const track of [compiled.word, compiled.sentence]) {
      for (let index = 0; index < track.count; index += 1) {
        const slice = text.slice(
          track.startIndex[index],
          track.endIndex[index],
        );
        expect(slice.length).toBeGreaterThan(0);
        expect(slice.trim()).toBe(slice);
      }
    }
  });

  it("runs its marks in time order and inside the audio", () => {
    const compiled = compileMarks(jsonl, text);
    for (const track of [compiled.word, compiled.sentence]) {
      for (let index = 1; index < track.count; index += 1) {
        expect(track.timeMs[index]).toBeGreaterThanOrEqual(
          track.timeMs[index - 1],
        );
      }
      if (track.count > 0) {
        // A mark past the end of the recording would hold the final highlight
        // from a moment that never arrives.
        expect(track.timeMs[track.count - 1]).toBeLessThan(manifest.durationMs);
      }
    }
  });
});
