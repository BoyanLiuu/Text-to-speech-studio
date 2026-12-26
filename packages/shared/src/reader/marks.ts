import {
  buildByteBoundaryMap,
  toUtf16Index,
  type ByteBoundaryMap,
} from "./offsets.ts";

/**
 * Speech marks: parsing, validation, and compilation into typed arrays.
 *
 * The provider emits one JSON object per line. Nothing about that file is
 * trusted here — FEATURE_ARCHITECTURE.md §5 requires verifying "offsets/time/
 * order/text association", and the last of those is the one that matters most:
 * a mark whose byte range does not spell the word it claims is a mark for a
 * *different text*, and highlighting from it would move the highlight to the
 * wrong place with complete confidence.
 *
 * Validation is per-mark and lenient by design. One unusable mark drops that
 * mark; it does not reject the recording. Only an empty result degrades the
 * version to audio-only, which is what §5 asks for.
 */

export type MarkKind = "word" | "sentence";

export type SpeechMark = {
  /** Milliseconds from the start of the audio. */
  readonly time: number;
  readonly type: MarkKind;
  /** UTF-8 byte offset into the canonical text, inclusive. */
  readonly start: number;
  /** UTF-8 byte offset, exclusive. */
  readonly end: number;
  readonly value: string;
};

/** Why a mark was dropped. Counted, so the reader can say how much it lost. */
export type MarkRejection =
  | "MALFORMED_LINE"
  | "UNKNOWN_TYPE"
  | "BAD_TIME"
  | "BAD_RANGE"
  | "OFFSET_NOT_A_BOUNDARY"
  | "TEXT_MISMATCH";

export type ParsedMarks = {
  readonly marks: readonly SpeechMark[];
  readonly rejections: Readonly<Record<MarkRejection, number>>;
};

const emptyRejections = (): Record<MarkRejection, number> => ({
  MALFORMED_LINE: 0,
  UNKNOWN_TYPE: 0,
  BAD_TIME: 0,
  BAD_RANGE: 0,
  OFFSET_NOT_A_BOUNDARY: 0,
  TEXT_MISMATCH: 0,
});

const isFiniteInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);

/**
 * Parse JSONL into marks, checking each against the text it claims to describe.
 *
 * Marks of types this reader does not use (`viseme`, `ssml`) are not
 * rejections — they are simply not ours, and counting them as damage would make
 * a healthy file look broken.
 */
export const parseMarks = (
  jsonl: string,
  text: string,
  map: ByteBoundaryMap = buildByteBoundaryMap(text),
): ParsedMarks => {
  const rejections = emptyRejections();
  const marks: SpeechMark[] = [];

  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      rejections.MALFORMED_LINE += 1;
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) {
      rejections.MALFORMED_LINE += 1;
      continue;
    }

    const record = parsed as Record<string, unknown>;
    if (record.type !== "word" && record.type !== "sentence") {
      // A viseme line is not a defect; it is a kind this reader ignores.
      if (typeof record.type === "string") continue;
      rejections.UNKNOWN_TYPE += 1;
      continue;
    }

    if (!isFiniteInteger(record.time) || record.time < 0) {
      rejections.BAD_TIME += 1;
      continue;
    }
    if (
      !isFiniteInteger(record.start) ||
      !isFiniteInteger(record.end) ||
      record.start < 0 ||
      record.end <= record.start
    ) {
      rejections.BAD_RANGE += 1;
      continue;
    }
    if (typeof record.value !== "string") {
      rejections.TEXT_MISMATCH += 1;
      continue;
    }

    const startIndex = toUtf16Index(map, record.start);
    const endIndex = toUtf16Index(map, record.end);
    if (startIndex === null || endIndex === null) {
      rejections.OFFSET_NOT_A_BOUNDARY += 1;
      continue;
    }

    // The check that catches marks belonging to another text. Everything above
    // is shape; this is identity.
    if (text.slice(startIndex, endIndex) !== record.value) {
      rejections.TEXT_MISMATCH += 1;
      continue;
    }

    marks.push({
      time: record.time,
      type: record.type,
      start: record.start,
      end: record.end,
      value: record.value,
    });
  }

  return { marks, rejections };
};

/**
 * One kind of mark, as three parallel typed arrays.
 *
 * §5 asks for exactly this: `Uint32Array` per field, twelve bytes a mark, no
 * objects on the hot path. The search runs on every animation frame, and an
 * array of objects would make it a pointer chase through the heap instead of
 * three sequential loads.
 *
 * `startIndex`/`endIndex` are **UTF-16 indices**, already converted. The byte
 * offsets are not kept: nothing downstream of here wants them, and keeping both
 * is how the wrong one gets used.
 */
export type CompiledTrack = {
  readonly timeMs: Uint32Array;
  readonly startIndex: Uint32Array;
  readonly endIndex: Uint32Array;
  readonly count: number;
};

export type CompiledMarks = {
  readonly word: CompiledTrack;
  readonly sentence: CompiledTrack;
  readonly rejections: Readonly<Record<MarkRejection, number>>;
};

const EMPTY_TRACK: CompiledTrack = {
  timeMs: new Uint32Array(0),
  startIndex: new Uint32Array(0),
  endIndex: new Uint32Array(0),
  count: 0,
};

const compileTrack = (
  marks: readonly SpeechMark[],
  map: ByteBoundaryMap,
  kind: MarkKind,
): CompiledTrack => {
  const selected = marks
    .filter((mark) => mark.type === kind)
    // Sorted by time, then by start, so a deterministic tie policy exists
    // rather than depending on the file's order. §5 requires one.
    .sort((a, b) => a.time - b.time || a.start - b.start);

  const count = selected.length;
  if (count === 0) return EMPTY_TRACK;

  const timeMs = new Uint32Array(count);
  const startIndex = new Uint32Array(count);
  const endIndex = new Uint32Array(count);

  selected.forEach((mark, index) => {
    timeMs[index] = mark.time;
    // Already validated as boundaries by `parseMarks`; the non-null assertions
    // the compiler would need are avoided by falling back to 0, which cannot be
    // reached for a mark that got this far.
    startIndex[index] = toUtf16Index(map, mark.start) ?? 0;
    endIndex[index] = toUtf16Index(map, mark.end) ?? 0;
  });

  return { timeMs, startIndex, endIndex, count };
};

export const compileMarks = (jsonl: string, text: string): CompiledMarks => {
  // Built once and passed down. Building it per call — which an earlier shape of
  // this did three times — allocates four bytes per byte of text each time, and
  // for a 100,000-character document that is the largest allocation in the
  // reader made twice over for nothing.
  const map = buildByteBoundaryMap(text);
  const { marks, rejections } = parseMarks(jsonl, text, map);
  return {
    word: compileTrack(marks, map, "word"),
    sentence: compileTrack(marks, map, "sentence"),
    rejections,
  };
  // `map` goes out of scope here, which is the release §5 asks for: it is needed
  // to compile the tracks and never again.
};

/**
 * The index of the last mark that began at or before `timeMs`, or -1.
 *
 * Binary search for the **rightmost** match. Equal timestamps are possible —
 * the fixture's sentence and first word share one — so the loop must not stop
 * at the first hit, and the tie policy is "the latest of them", fixed by the
 * sort in `compileTrack` rather than by the file's order.
 */
export const findActiveIndex = (
  track: CompiledTrack,
  timeMs: number,
): number => {
  if (track.count === 0 || timeMs < track.timeMs[0]) return -1;

  let low = 0;
  let high = track.count - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (track.timeMs[mid] <= timeMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
};

/**
 * The mark covering a UTF-16 index, for click-to-seek, or -1.
 *
 * A separate search because the tracks are ordered by *time*, and §5 notes that
 * a click needs offset order. Sentence marks of a well-formed file are in both
 * orders at once, so this scans rather than assuming: 15 sentences for the
 * fixture, and a click is not a hot path.
 */
export const findIndexAtOffset = (
  track: CompiledTrack,
  utf16Index: number,
): number => {
  for (let index = 0; index < track.count; index += 1) {
    if (
      utf16Index >= track.startIndex[index] &&
      utf16Index < track.endIndex[index]
    ) {
      return index;
    }
  }
  return -1;
};
