import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitSentences, splitWords } from "@readalong/shared/reader";

/**
 * This module against the committed fixture the other copy produced.
 *
 * `tools/reader-fixture/build.mjs` has its own `splitWords`/`splitSentences`,
 * and `apps/web/public/fixtures/reading-along/marks.jsonl` is what they actually
 * emitted over `text.txt`. Checking this module against that file is what keeps
 * two definitions of "where is this word" from drifting — and the drift matters:
 * `parseMarks` verifies that a mark's byte range still spells its value, so a
 * worker segmenting differently from the provider's marks would produce
 * recordings whose highlighting silently vanishes with `TEXT_MISMATCH`.
 *
 * Reads the committed artefact rather than regenerating it. Regenerating needs
 * macOS `say` and would make this test a measurement of the machine running it.
 *
 * Lives in `apps/web` rather than beside the code it tests because that is where
 * the fixture lives, and because `packages/shared` carries no Node types on
 * purpose — it is browser-safe, and a test importing `node:fs` there would be
 * the first crack in that.
 */

// From the package root, not from `import.meta.url`: under Vite that is not a
// file URL and `readFileSync` rejects it. Vitest runs with this package as its
// root; if that ever stops holding, this throws at import rather than skipping
// quietly, which is the failure mode worth having.
const base = join(process.cwd(), "public/fixtures/reading-along");

const text = readFileSync(join(base, "text.txt"), "utf8");

type Mark = {
  time: number;
  type: "word" | "sentence";
  start: number;
  end: number;
  value: string;
};

const marks: Mark[] = readFileSync(join(base, "marks.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Mark);

const rangesOf = (kind: Mark["type"]) =>
  marks
    .filter((mark) => mark.type === kind)
    .map((mark) => ({ value: mark.value, start: mark.start, end: mark.end }));

describe("segmentation agrees with the committed fixture", () => {
  it("finds the same words, in the same byte ranges", () => {
    expect(splitWords(text)).toEqual(rangesOf("word"));
  });

  it("finds the same sentences, in the same byte ranges", () => {
    expect(splitSentences(text)).toEqual(rangesOf("sentence"));
  });

  it("read a fixture with something in it", () => {
    // Guards the two above: both pass trivially if the file is missing a kind
    // of mark, and `readFileSync` succeeding says nothing about the contents.
    expect(rangesOf("word").length).toBeGreaterThan(100);
    expect(rangesOf("sentence").length).toBeGreaterThan(5);
  });
});
