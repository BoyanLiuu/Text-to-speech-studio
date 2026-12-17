/**
 * The archive's `manifest.json`.
 *
 * FEATURE_ARCHITECTURE.md §6 names its fields and, more usefully, names what it
 * must *not* carry: "no IDs/URLs/secrets". A manifest is the part of an export
 * that outlives the session — it gets committed to repositories, attached to
 * emails and pasted into issues — so a signed URL or an internal identifier in
 * it is a credential or a reference that leaks by being helpful.
 *
 * `timingPolicy` is the field that keeps this honest. These subtitles are one
 * cue per sentence ending where the next begins, which is not how captions are
 * authored, and a file that does not say so invites being treated as one that
 * was.
 */

export type ExportManifest = {
  readonly schemaVersion: 1;
  readonly title: string;
  readonly languageCode: string;
  readonly voice: string;
  readonly engine: string;
  /** Milliseconds, or null when the recording's length is not known. */
  readonly durationMs: number | null;
  /** How the speech marks address the text. */
  readonly offsetEncoding: "utf-8-bytes";
  readonly timingPolicy: string;
  /** Exactly the files in this archive, so the manifest cannot over-promise. */
  readonly files: readonly string[];
  readonly exportedAt: string;
  /**
   * True when the audio came from a local development fixture rather than the
   * provider. Carried because someone reading this file later cannot tell by
   * listening, and a measurement taken against a synthetic recording should be
   * labelled as one.
   */
  readonly synthetic: boolean;
};

export const TIMING_POLICY =
  "Subtitle cues are one per sentence, each ending where the next begins and the last at the recording's end. They are estimated sentence captions derived from speech marks, not professionally timed closed captions: there is no reading-speed limit, no line breaking and no gap between cues.";

export const buildManifest = (input: {
  title: string;
  languageCode: string;
  voice: string;
  engine: string;
  durationMs: number;
  files: readonly string[];
  synthetic: boolean;
  exportedAt: string;
}): ExportManifest => ({
  schemaVersion: 1,
  title: input.title,
  languageCode: input.languageCode,
  voice: input.voice,
  engine: input.engine,
  // Null rather than 0: "not known" and "zero length" are different facts, and a
  // reader of this file cannot tell them apart from a 0.
  durationMs: input.durationMs > 0 ? input.durationMs : null,
  offsetEncoding: "utf-8-bytes",
  timingPolicy: TIMING_POLICY,
  files: [...input.files],
  exportedAt: input.exportedAt,
  synthetic: input.synthetic,
});

/**
 * A filename safe to hand a filesystem, derived from a document title.
 *
 * §6 asks for a sanitized filename. The rules are the intersection of what
 * Windows, macOS and Linux refuse: the reserved characters, control characters,
 * leading and trailing dots and spaces, and the Windows device names. An empty
 * result falls back rather than producing a file called `.mp3`.
 */
export const safeFilename = (title: string, extension: string): string => {
  const base = title
    // eslint-disable-next-line no-control-regex -- the point is control chars
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    // Stripped *after* truncating, not before. Slicing can cut a title mid-way
    // and leave a trailing dot behind — Windows drops a trailing stem dot, so
    // `report.` and `report` become the same file, which is the collision this
    // strip exists to prevent.
    .replace(/^[\s.]+|[\s.]+$/g, "");

  // `CON.mp3` is still the console device on Windows, extension or not.
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const safe = base === "" || reserved.test(base) ? "recording" : base;
  return `${safe}.${extension}`;
};

/**
 * The file extension an asset URL implies, from an allowlist.
 *
 * `url.split(".").pop()` is only an extension for a clean dotted path. For a
 * signed URL — which every asset becomes at M09 — it returns
 * `mp3?X-Amz-Signature=…`, and that string went on to be the download's
 * filename, the ZIP entry name (where a `/` in a path-style URL creates
 * directories) and an entry in `manifest.json`'s `files`: a signature written
 * into the one file this module states must carry no URLs or secrets.
 *
 * So the path is parsed properly and the result checked against formats a
 * browser will actually play. Anything else falls back rather than being
 * trusted: a wrong-but-safe extension costs a rename, a smuggled query string
 * costs a credential.
 */
const AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "ogg", "opus", "wav"] as const;

/** A host global; this package targets ES2022 and declares no DOM types. */
declare const URL: new (url: string, base?: string) => { pathname: string };

export const audioExtensionFor = (url: string | null): string => {
  if (url === null) return "mp3";
  let pathname: string;
  try {
    // A relative URL — which the local fixture is — needs a base to parse
    // against. The base is never read; only the path matters.
    pathname = new URL(url, "https://example.invalid").pathname;
  } catch {
    return "mp3";
  }
  const candidate = pathname.split("/").pop()?.split(".").pop()?.toLowerCase();
  return candidate !== undefined &&
    (AUDIO_EXTENSIONS as readonly string[]).includes(candidate)
    ? candidate
    : "mp3";
};
