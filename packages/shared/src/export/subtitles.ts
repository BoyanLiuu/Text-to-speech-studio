/**
 * SRT and WebVTT, built from sentence marks.
 *
 * FEATURE_ARCHITECTURE.md §6 is unusually specific here, and every rule in it is
 * a variant of one instruction: **do not invent timing**. A cue's start is a
 * mark's time. Its end is the next mark's start, or — for the last cue — the
 * audio's known duration. When neither is available the cue is dropped, because
 * the alternative is making a number up, and a subtitle file with a fabricated
 * end looks exactly as authoritative as one without.
 *
 * §6 also requires these be described as what they are: estimated sentence
 * captions, not professionally timed closed captions. One cue per sentence,
 * ending when the next begins, is not how captions are authored — it has no
 * reading-speed limit, no line breaking and no gap between cues. The manifest
 * and the UI say so; this module just refuses to pretend otherwise.
 */

export type SubtitleCue = {
  /** Milliseconds, inclusive. */
  readonly startMs: number;
  /** Milliseconds, exclusive. */
  readonly endMs: number;
  readonly text: string;
};

export type CueSource = {
  readonly startMs: number;
  readonly text: string;
};

export type BuildCuesResult = {
  readonly cues: readonly SubtitleCue[];
  /** Cues dropped because no honest end could be given. */
  readonly dropped: number;
};

/**
 * Pair each mark with an end, dropping those that cannot have one.
 *
 * `durationMs` of 0 means unknown, and then the final mark has no end: §6 says
 * "do not invent end duration", so it is dropped rather than given an arbitrary
 * tail. Earlier marks are unaffected — their end is the next one's start.
 *
 * Duplicate starts are merged rather than emitted as zero-length cues. Two marks
 * claiming the same instant is a real thing a provider emits, and the
 * deterministic resolution §6 asks for is to keep the first and fold the rest
 * into it: a cue of zero length is not displayable, and dropping all but the
 * last would silently discard text.
 */
export const buildCues = (
  marks: readonly CueSource[],
  durationMs: number,
): BuildCuesResult => {
  const ordered = [...marks]
    .filter(
      (mark) =>
        Number.isFinite(mark.startMs) &&
        mark.startMs >= 0 &&
        mark.text.trim() !== "",
    )
    .sort((a, b) => a.startMs - b.startMs);

  // Fold runs of equal starts into one cue, joining their text in order.
  const merged: CueSource[] = [];
  for (const mark of ordered) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.startMs === mark.startMs) {
      merged[merged.length - 1] = {
        startMs: last.startMs,
        text: `${last.text} ${mark.text}`,
      };
      continue;
    }
    merged.push(mark);
  }

  const cues: SubtitleCue[] = [];
  let dropped = 0;

  merged.forEach((mark, index) => {
    const next = merged[index + 1];
    const endMs = next !== undefined ? next.startMs : durationMs;

    // An end at or before the start is not a cue. For the last mark this means
    // the duration is unknown or the mark lies past the end of the audio; for
    // any other it means the marks disagree with their own order, which this
    // function will not paper over.
    if (!Number.isFinite(endMs) || endMs <= mark.startMs) {
      dropped += 1;
      return;
    }

    cues.push({ startMs: mark.startMs, endMs, text: mark.text });
  });

  return { cues, dropped };
};

/**
 * Cue text, flattened to lines a subtitle file can carry.
 *
 * A blank line terminates a cue in both formats, and a sentence spanning a
 * paragraph break contains one — so the snapshot's own line breaks are collapsed
 * to single spaces rather than preserved. Preserving them produces a file that
 * parses as several truncated cues, which is worse than losing the line break.
 *
 * `-->` is removed for the same reason: it is the cue timing delimiter, and a
 * sentence containing it would make the following line read as a new cue.
 */
const flatten = (text: string): string =>
  text
    .replace(/\s*\n\s*/g, " ")
    .replace(/-->/g, "→")
    .trim();

/**
 * WebVTT additionally needs the three XML-ish characters escaped, because cue
 * payloads may contain markup tags (`<i>`, `<c.classname>`) and an unescaped
 * `<` in a sentence would be parsed as one.
 */
const escapeVtt = (text: string): string =>
  flatten(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** `HH:MM:SS,mmm` for SRT, `HH:MM:SS.mmm` for VTT. */
const timestamp = (totalMs: number, msSeparator: "," | "."): string => {
  const ms = Math.max(0, Math.round(totalMs));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const milliseconds = ms % 1000;
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${msSeparator}${pad(milliseconds, 3)}`;
};

/**
 * SRT: numbered cues, comma milliseconds, CRLF line endings.
 *
 * Numbering is sequential over the cues that survived, not over the marks that
 * went in — a file with gaps in its numbering is malformed, and the cues that
 * were dropped are reported separately rather than represented by a hole.
 */
export const toSrt = (cues: readonly SubtitleCue[]): string =>
  cues
    .flatMap((cue, index) => [
      String(index + 1),
      `${timestamp(cue.startMs, ",")} --> ${timestamp(cue.endMs, ",")}`,
      flatten(cue.text),
      // The blank line that terminates a cue. Built as an array element rather
      // than by joining each cue block separately — doing that produced one line
      // terminator where a blank line was needed, so every cue after the first
      // was read as part of the one before it.
      "",
    ])
    .join("\r\n");

/** WebVTT: `WEBVTT` header, dot milliseconds, LF line endings. */
export const toVtt = (cues: readonly SubtitleCue[]): string =>
  [
    "WEBVTT",
    "",
    ...cues.flatMap((cue) => [
      `${timestamp(cue.startMs, ".")} --> ${timestamp(cue.endMs, ".")}`,
      escapeVtt(cue.text),
      "",
    ]),
  ].join("\n");
