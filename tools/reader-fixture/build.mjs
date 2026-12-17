#!/usr/bin/env node
/**
 * Build the reader's matching fixture: real speech with measured word timings.
 *
 * FEATURE_ARCHITECTURE.md §1 requires "known matching fixtures" for actual
 * playback, and forbids attaching mismatching marks to arbitrary text. Gate 1
 * forbids calling Polly. Both can be satisfied at once, but only by producing
 * the audio and the timings from the same act:
 *
 *   1. split the canonical text into words, keeping each word's UTF-8 byte
 *      offsets into that exact text;
 *   2. synthesize each word on its own with macOS `say`, to a WAV whose frame
 *      count is its exact duration;
 *   3. concatenate those clips with a fixed gap, accumulating frames — so every
 *      word's start and end time is *measured*, not estimated;
 *   4. encode the joined WAV to AAC and write the marks as JSONL.
 *
 * The result is a recording that genuinely says those words at those times. No
 * number in the marks file is invented, which is the whole point: a fixture with
 * plausible-looking timings would let the reader pass while being wrong, and the
 * reader is the one part of this product whose entire job is being right about
 * time.
 *
 * Word-by-word synthesis is why this sounds clipped rather than fluent. That is
 * the honest trade: prosody is sacrificed to keep the boundaries exact. It is a
 * development fixture for verifying synchronization, labelled as such
 * everywhere it appears, and M10 replaces it with real provider output.
 *
 * macOS only, and run by hand — the outputs are committed so neither the app nor
 * CI needs `say`. Re-run with `node tools/reader-fixture/build.mjs`.
 */

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const OUT = join(
  HERE,
  "..",
  "..",
  "apps",
  "web",
  "public",
  "fixtures",
  "reading-along",
);

/** The voice is recorded in the manifest; it is a local voice, never a Polly one. */
const VOICE = "Samantha";
const SAMPLE_RATE = 22_050;
/**
 * Silence between words, in milliseconds.
 *
 * Not cosmetic. Without a gap, one word's last frame and the next word's first
 * frame are the same instant, and a binary search for "the last word that began
 * at or before t" has a tie to break on every boundary. The gap makes every
 * boundary unambiguous, which is what lets the fixture distinguish a correct
 * search from one that is off by one.
 */
const GAP_MS = 60;

const ms = (frames) => Math.round((frames / SAMPLE_RATE) * 1000);
const frames = (milliseconds) =>
  Math.round((milliseconds / 1000) * SAMPLE_RATE);

/** Read a mono 16-bit PCM WAV, returning its sample data and frame count. */
const readWav = (path) => {
  const buffer = readFileSync(path);
  if (
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error(`${path} is not a WAV file`);
  }

  let offset = 12;
  let fmt;
  let data;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = buffer.subarray(offset + 8, offset + 8 + size);
    if (id === "fmt ") fmt = body;
    if (id === "data") data = body;
    // Chunks are word-aligned: an odd size is followed by a pad byte.
    offset += 8 + size + (size % 2);
  }
  if (fmt === undefined || data === undefined)
    throw new Error(`${path} has no fmt/data chunk`);

  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
    throw new Error(
      `${path} is ${channels}ch ${rate}Hz ${bits}bit, expected 1ch ${SAMPLE_RATE}Hz 16bit`,
    );
  }

  return { data, frameCount: data.length / 2 };
};

const writeWav = (path, pcm, frameCount) => {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  writeFileSync(path, Buffer.concat([header, pcm]));
  return frameCount;
};

/**
 * Words, with the UTF-8 byte offsets the provider would report.
 *
 * `end` is exclusive, matching Polly's convention and the reader's byte map. A
 * word is a run of letters, digits, apostrophes and hyphens — punctuation is
 * deliberately outside the mark, because a highlight that swallows the comma
 * after a word looks like an off-by-one even when the timing is right.
 */
const splitWords = (text) => {
  const words = [];
  const pattern = /[\p{Letter}\p{Number}][\p{Letter}\p{Number}'’-]*/gu;
  const encoder = new TextEncoder();
  for (const match of text.matchAll(pattern)) {
    const before = encoder.encode(text.slice(0, match.index)).length;
    words.push({
      value: match[0],
      start: before,
      end: before + encoder.encode(match[0]).length,
    });
  }
  return words;
};

/**
 * Sentences, as byte ranges over the same text.
 *
 * Split on terminal punctuation followed by whitespace, plus paragraph breaks —
 * enough for this fixture and nothing like a general sentence segmenter. The
 * heading has no terminator and is its own sentence.
 */
const splitSentences = (text) => {
  const encoder = new TextEncoder();
  const sentences = [];
  const pattern = /[^.!?\n]+(?:[.!?]+|\n|$)/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[0].trim();
    if (value === "") continue;
    const charStart = match.index + match[0].indexOf(value[0]);
    const before = encoder.encode(text.slice(0, charStart)).length;
    sentences.push({
      value,
      start: before,
      end: before + encoder.encode(value).length,
    });
  }
  return sentences;
};

const main = () => {
  if (process.platform !== "darwin") {
    throw new Error(
      "This generator needs macOS `say`. The outputs are committed; you do not need to run it.",
    );
  }

  const text =
    readFileSync(join(HERE, "sample.txt"), "utf8")
      .replace(/\r\n/g, "\n")
      .trimEnd() + "\n";
  const words = splitWords(text);
  const sentences = splitSentences(text);
  console.log(`${words.length} words, ${sentences.length} sentences`);

  const scratch = mkdtempSync(join(tmpdir(), "readalong-fixture-"));
  const gap = Buffer.alloc(frames(GAP_MS) * 2);
  const chunks = [];
  let cursor = 0;
  const wordMarks = [];

  try {
    words.forEach((word, index) => {
      const wav = join(scratch, `w${index}.wav`);
      execFileSync("say", [
        "-v",
        VOICE,
        "--file-format=WAVE",
        `--data-format=LEI16@${SAMPLE_RATE}`,
        "-o",
        wav,
        // `--` would be read as text; the word goes through argv, never a shell.
        word.value,
      ]);
      const { data, frameCount } = readWav(wav);
      wordMarks.push({
        time: ms(cursor),
        type: "word",
        start: word.start,
        end: word.end,
        value: word.value,
        // Not part of Polly's format. Written so the sentence marks below can be
        // derived from measurements rather than guessed, then dropped.
        endTime: ms(cursor + frameCount),
      });
      chunks.push(data, gap);
      cursor += frameCount + gap.length / 2;
      if ((index + 1) % 25 === 0) console.log(`  ${index + 1}/${words.length}`);
    });

    const joined = join(scratch, "joined.wav");
    const pcm = Buffer.concat(chunks);
    writeWav(joined, pcm, cursor);
    const durationMs = ms(cursor);

    mkdirSync(OUT, { recursive: true });
    execFileSync("afconvert", [
      "-f",
      "mp4f",
      "-d",
      "aac",
      "-b",
      "64000",
      joined,
      join(OUT, "audio.m4a"),
    ]);

    /**
     * A sentence mark spans its words. Its `time` is the first word's start, so
     * that a search over sentence marks and a search over word marks agree at a
     * boundary instead of disagreeing by one frame.
     */
    const sentenceMarks = sentences
      .map((sentence) => {
        const inside = wordMarks.filter(
          (mark) => mark.start >= sentence.start && mark.end <= sentence.end,
        );
        if (inside.length === 0) return null;
        return {
          time: inside[0].time,
          type: "sentence",
          start: sentence.start,
          end: sentence.end,
          value: sentence.value,
        };
      })
      .filter((mark) => mark !== null);

    const marks = [
      ...wordMarks.map(({ endTime: _drop, ...mark }) => mark),
      ...sentenceMarks,
    ].sort((a, b) => a.time - b.time || (a.type === "sentence" ? -1 : 1));

    writeFileSync(
      join(OUT, "marks.jsonl"),
      marks.map((mark) => JSON.stringify(mark)).join("\n") + "\n",
    );
    writeFileSync(join(OUT, "text.txt"), text);
    writeFileSync(
      join(OUT, "manifest.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          title: "Reading Along",
          languageCode: "en-US",
          /** The local voice that spoke it. Never a Polly voice id. */
          voice: `macos:${VOICE}`,
          engine: "macos-say",
          synthetic: true,
          durationMs,
          offsetEncoding: "utf-8-bytes",
          timingPolicy:
            "Word times are measured from per-word synthesis, not estimated. Sentence times are the first word's measured start.",
          wordMarkCount: wordMarks.length,
          sentenceMarkCount: sentenceMarks.length,
          files: ["audio.m4a", "marks.jsonl", "text.txt"],
        },
        null,
        2,
      ) + "\n",
    );

    /**
     * The same text as a module, so the mock can seed it synchronously.
     *
     * Emitted here rather than typed by hand: the stored snapshot and the marks
     * must be byte-identical or every mark fails its text-association check, and
     * two copies of a 1 kB string maintained separately will diverge. A test
     * asserts the two files still match.
     */
    writeFileSync(
      join(
        HERE,
        "..",
        "..",
        "apps",
        "web",
        "src",
        "mocks",
        "reading-along-text.ts",
      ),
      [
        "// Generated by tools/reader-fixture/build.mjs. Do not edit.",
        "//",
        "// The exact snapshot the committed fixture audio was synthesized from.",
        "// Byte-identical to public/fixtures/reading-along/text.txt, which a test",
        "// checks — the speech marks address this text by byte offset, so a single",
        "// character of drift invalidates all 196 of them.",
        "export const READING_ALONG_TEXT = " + JSON.stringify(text) + ";",
        "",
      ].join("\n"),
    );

    console.log(`wrote ${OUT}`);
    console.log(
      `duration ${(durationMs / 1000).toFixed(1)}s, ${marks.length} marks`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

main();
