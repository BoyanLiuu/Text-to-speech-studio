import { execFile } from "node:child_process";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  splitSentences,
  splitWords,
  type SpeechMark,
} from "@readalong/shared/reader";
import type {
  SpeechProvider,
  SynthesisRequest,
  SynthesizedAudio,
} from "./provider.ts";

/**
 * Real speech with measured word timings, from macOS `say`.
 *
 * The same act as `tools/reader-fixture/build.mjs`, which produced the committed
 * reader fixture, moved behind the provider port so the worker can call it per
 * generation. Its argument is worth restating because it is the whole reason
 * this exists rather than a stub:
 *
 *   1. split the canonical text into words, keeping each word's UTF-8 byte
 *      offsets into that exact text;
 *   2. synthesize each word on its own to a WAV, whose frame count *is* its
 *      duration;
 *   3. concatenate with a fixed gap, accumulating frames — so every word's
 *      start is measured, not estimated;
 *   4. encode the joined WAV to AAC.
 *
 * The result genuinely says those words at those times. **No number in the marks
 * is invented**, which is the point: §1 forbids attaching mismatching marks to
 * arbitrary text as if it were real synthesis, and a fixture with
 * plausible-looking timings would let the reader pass while being wrong.
 *
 * ### What it costs, and why that is accepted
 *
 * Word-by-word synthesis sounds clipped rather than fluent, and it is slow —
 * one `say` invocation per word, per stage. A long document takes minutes. Both
 * are the honest trade: prosody and speed are sacrificed to keep the boundaries
 * exact, generation is asynchronous by design, and M10 replaces this with
 * provider output. The alternative — one `say` call for the whole text — is
 * fast, fluent, and cannot say when any word began.
 *
 * ### macOS only, deliberately not faked elsewhere
 *
 * `unavailableReason` answers on any other platform and the worker refuses to
 * claim a stage. There is no fallback that interpolates timings, because that is
 * the one defect this product cannot ship: a reader confidently highlighting the
 * wrong word teaches its user that the feature is broken.
 */

const run = promisify(execFile);

/** 24 kHz, the sample rate §3 proposes for the real thing. */
const SAMPLE_RATE = 24_000;

/** The local voice. Never a Polly voice id — this is not Polly. */
const VOICE = "Samantha";

/**
 * Silence between words, in milliseconds.
 *
 * Not cosmetic. Without a gap, one word's last frame and the next word's first
 * frame are the same instant, and a binary search for "the last word that began
 * at or before t" has a tie to break on every boundary. The gap makes every
 * boundary unambiguous.
 */
const GAP_MS = 60;

const framesToMs = (frames: number): number =>
  Math.round((frames / SAMPLE_RATE) * 1000);

const msToFrames = (milliseconds: number): number =>
  Math.round((milliseconds / 1000) * SAMPLE_RATE);

/** Read a mono 16-bit PCM WAV, returning its sample data and frame count. */
const readWav = (buffer: Buffer, label: string) => {
  if (
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error(`${label} is not a WAV file`);
  }

  let offset = 12;
  let fmt: Buffer | undefined;
  let data: Buffer | undefined;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = buffer.subarray(offset + 8, offset + 8 + size);
    if (id === "fmt ") fmt = body;
    if (id === "data") data = body;
    // Chunks are word-aligned: an odd size is followed by a pad byte.
    offset += 8 + size + (size % 2);
  }
  if (fmt === undefined || data === undefined) {
    throw new Error(`${label} has no fmt/data chunk`);
  }

  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
    throw new Error(
      `${label} is ${channels}ch ${rate}Hz ${bits}bit, expected 1ch ${SAMPLE_RATE}Hz 16bit`,
    );
  }

  return { data, frameCount: data.length / 2 };
};

const wavHeader = (pcmBytes: number): Buffer => {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBytes, 4);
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
  header.writeUInt32LE(pcmBytes, 40);
  return header;
};

/**
 * Synthesize every word, measuring each one.
 *
 * The shared step behind both stages. Each word goes through `argv`, never a
 * shell: a document is user text, and `say -- "$word"` with a shell between them
 * is a command injection with a microphone attached.
 *
 * ### Why the samples go to a sink rather than into an array
 *
 * `TEXT.maxNormalizedCodePoints` permits 100 000 characters — roughly 20 000
 * words, each about half a second of 24 kHz mono 16-bit audio, so **around
 * 480 MB of PCM**. Returning it as a list of buffers held all of that at once,
 * and `Buffer.concat` then held a second copy. The marks stage never looked at a
 * single byte of it.
 *
 * So samples are handed to the caller as they are produced. `synthesizeMarks`
 * passes no sink and retains nothing; `synthesizeAudio` appends straight to the
 * file it is building.
 */
const measureWords = async (
  request: SynthesisRequest,
  scratch: string,
  sink?: (samples: Buffer) => Promise<void>,
): Promise<{ marks: SpeechMark[]; totalFrames: number }> => {
  const segments = splitWords(request.text);
  const gapFrames = msToFrames(GAP_MS);
  const gap = Buffer.alloc(gapFrames * 2);

  const marks: SpeechMark[] = [];
  let cursor = 0;

  for (const [index, segment] of segments.entries()) {
    const wav = join(scratch, `w${index}.wav`);
    await run("say", [
      "-v",
      VOICE,
      "--file-format=WAVE",
      `--data-format=LEI16@${SAMPLE_RATE}`,
      "-o",
      wav,
      segment.value,
    ]);

    const { data, frameCount } = readWav(await readFile(wav), wav);
    marks.push({
      time: framesToMs(cursor),
      type: "word",
      start: segment.start,
      end: segment.end,
      value: segment.value,
    });

    if (sink !== undefined) {
      await sink(data);
      await sink(gap);
    }

    cursor += frameCount + gapFrames;
    // The per-word WAV is not needed again. Left behind, 20 000 of them sit in
    // the scratch directory until the whole synthesis finishes.
    await rm(wav, { force: true });
  }

  return { marks, totalFrames: cursor };
};

/**
 * Sentence marks, derived from the words that were measured.
 *
 * A sentence's `time` is its first word's measured start, so a search over
 * sentence marks and a search over word marks agree at a boundary instead of
 * disagreeing by a frame. A sentence containing no measured word — punctuation
 * only — produces nothing rather than a mark at an invented time.
 */
const sentenceMarks = (
  text: string,
  words: readonly SpeechMark[],
): SpeechMark[] => {
  // Both lists are in position order, so one cursor walks them together rather
  // than scanning every word for every sentence — which was quadratic, and at
  // 20 000 words over 1 000 sentences is twenty million comparisons to find
  // a thousand answers.
  let index = 0;
  const marks: SpeechMark[] = [];

  for (const sentence of splitSentences(text)) {
    while (index < words.length && words[index]!.start < sentence.start) {
      index += 1;
    }
    const first = words[index];
    // A sentence with no word inside it — punctuation only — produces nothing
    // rather than a mark at an invented time.
    if (first === undefined || first.end > sentence.end) continue;
    marks.push({
      time: first.time,
      type: "sentence",
      start: sentence.start,
      end: sentence.end,
      value: sentence.value,
    });
  }

  return marks;
};

const withScratch = async <T>(
  body: (scratch: string) => Promise<T>,
): Promise<T> => {
  const scratch = await mkdtemp(join(tmpdir(), "readalong-say-"));
  try {
    return await body(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

export const sayProvider: SpeechProvider = {
  engine: "macos-say",

  // Free and in-process: an interrupted attempt billed nobody and left no task
  // running anywhere, so redoing it costs CPU and nothing else.
  interruptedAttemptIsSafeToRedo: true,

  async unavailableReason() {
    if (process.platform !== "darwin") {
      return "The local speech provider needs macOS `say`, which this machine does not have. Nothing was claimed, reserved or charged.";
    }
    // Present is not the same as runnable. Both binaries are checked here, once,
    // rather than failing mid-synthesis with a reservation already spent.
    for (const binary of ["say", "afconvert"]) {
      try {
        await run("which", [binary]);
      } catch {
        return `The local speech provider needs \`${binary}\`, which is not on PATH.`;
      }
    }
    return null;
  },

  async synthesizeAudio(request): Promise<SynthesizedAudio> {
    return withScratch(async (scratch) => {
      const joined = join(scratch, "joined.wav");
      const handle = await open(joined, "w+");

      let totalFrames = 0;
      let wordCount = 0;
      try {
        // A placeholder header, patched once the length is known. The samples go
        // straight through to the file as each word is measured, so neither the
        // whole recording nor a concatenated copy of it is ever in memory.
        await handle.write(wavHeader(0), 0, 44, 0);
        let pcmBytes = 44;

        const measured = await measureWords(
          request,
          scratch,
          async (samples) => {
            await handle.write(samples, 0, samples.length, pcmBytes);
            pcmBytes += samples.length;
          },
        );
        totalFrames = measured.totalFrames;
        wordCount = measured.marks.length;

        await handle.write(wavHeader(pcmBytes - 44), 0, 44, 0);
      } finally {
        await handle.close();
      }

      if (wordCount === 0) {
        throw new Error("nothing to synthesize: the text contains no words");
      }

      // AAC in `.m4a`, because `afconvert` does not encode MP3. The extension
      // travels with the bytes so nothing downstream has to assume a format.
      const encoded = join(scratch, "audio.m4a");
      await run("afconvert", [
        "-f",
        "mp4f",
        "-d",
        "aac",
        "-b",
        "64000",
        joined,
        encoded,
      ]);

      const bytes = await readFile(encoded);
      return {
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        extension: "m4a",
        // Measured from the PCM that was encoded, not from the encoder's output:
        // AAC pads to a frame boundary, and the marks address the PCM.
        durationMs: framesToMs(totalFrames),
      };
    });
  },

  async synthesizeMarks(request) {
    return withScratch(async (scratch) => {
      // No sink: the marks stage needs frame counts, not samples.
      const { marks } = await measureWords(request, scratch);

      // Sorted by time, sentence before word at a tie, which is the order the
      // reader's two tracks are built from.
      return [...marks, ...sentenceMarks(request.text, marks)].sort(
        (a, b) => a.time - b.time || (a.type === "sentence" ? -1 : 1),
      );
    });
  },
};
