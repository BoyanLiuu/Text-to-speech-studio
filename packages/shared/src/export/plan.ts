import type { VersionCapability } from "../domain/index.ts";

/**
 * Which exports a recording can actually produce.
 *
 * FEATURE_ARCHITECTURE.md §6: "Audio-only version supports MP3/TXT; marks-only
 * supports JSONL/TXT; subtitles need both valid marks and duration." Deriving
 * that rather than enumerating it in the UI, because the UI is where it would
 * drift — and offering a download that cannot be produced is worse than not
 * offering it, since the failure arrives after the click.
 *
 * The text is always available. It is the one asset that needs no provider: the
 * snapshot is stored, and a reader who has lost the audio still has the words.
 */

export const EXPORT_FORMATS = [
  "audio",
  "text",
  "marks",
  "srt",
  "vtt",
  "zip",
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export type ExportAvailability = {
  readonly available: boolean;
  /** Why not, for the UI to say rather than disable silently. */
  readonly reason: string | null;
};

export type ExportInputs = {
  readonly capability: VersionCapability;
  /** A real asset exists and can be fetched. */
  readonly hasAudio: boolean;
  /** Marks parsed and validated to at least one usable sentence cue. */
  readonly sentenceCueCount: number;
  /** From the asset. 0 means unknown. */
  readonly durationMs: number;
};

const unavailable = (reason: string): ExportAvailability => ({
  available: false,
  reason,
});
const available: ExportAvailability = { available: true, reason: null };

export const exportAvailability = (
  format: ExportFormat,
  inputs: ExportInputs,
): ExportAvailability => {
  const hasMarks = inputs.sentenceCueCount > 0;

  switch (format) {
    case "text":
      // Always. The snapshot is stored and needs nothing from a provider.
      return available;

    case "audio":
      return inputs.hasAudio
        ? available
        : unavailable("This recording has no audio file.");

    case "marks":
      return hasMarks
        ? available
        : unavailable("This recording has no usable timing data.");

    case "srt":
    case "vtt":
      // §6 wants both. Without marks there is nothing to time; without a
      // duration the final cue has no honest end, and a subtitle file missing
      // its last line is a worse artefact than no subtitle file.
      if (!hasMarks) return unavailable("Subtitles need timing data.");
      if (inputs.durationMs <= 0) {
        return unavailable(
          "Subtitles need the recording's length, which is not known.",
        );
      }
      return available;

    case "zip":
      // The archive is worth producing whenever more than the text would go in
      // it. A zip containing one text file is a worse download than the text.
      return inputs.hasAudio || hasMarks
        ? available
        : unavailable("There is nothing to archive beyond the text itself.");
  }
};

/** Which formats a ZIP would contain, in the order §6 lists them. */
export const zipContents = (inputs: ExportInputs): ExportFormat[] =>
  (["audio", "text", "marks", "srt", "vtt"] as const).filter(
    (format) => exportAvailability(format, inputs).available,
  );
