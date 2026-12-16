import { TEXT } from "@readalong/shared/limits";

/**
 * Turning a dropped file into a string, safely.
 *
 * Everything here happens before a single character reaches the editor, and the
 * order is the point. FEATURE_ARCHITECTURE.md §2: "reject raw >1 MB before
 * decode, strict UTF-8 decode and malformed Unicode/control validation".
 *
 * Nothing in this module fetches or executes anything. A Markdown file full of
 * image links is read as bytes and converted as text; no URL in it is ever
 * followed. That is a product rule (D042) and also what keeps the phase 1
 * offline guarantee intact when someone imports one.
 */

/** What the file turned out to be, which decides whether it needs converting. */
export type ImportKind = "text" | "markdown";

export type ImportRejection =
  /** Not a `.txt` or `.md`. Checked by extension, before anything is read. */
  | { code: "UNSUPPORTED_TYPE"; filename: string; extension: string }
  /** Over the raw ceiling. Reported in bytes, because that is what was measured. */
  | { code: "FILE_TOO_LARGE"; bytes: number; limit: number }
  /** Not valid UTF-8. The only encoding this accepts, deliberately. */
  | { code: "NOT_UTF8"; filename: string }
  /** The browser could not read it at all — permissions, or a vanished file. */
  | { code: "UNREADABLE"; filename: string };

export type ImportResult =
  | { ok: true; kind: ImportKind; filename: string; content: string }
  | { ok: false; rejection: ImportRejection };

const EXTENSIONS: Record<string, ImportKind> = {
  txt: "text",
  md: "markdown",
  markdown: "markdown",
};

/** For the file input's `accept`, so the picker filters before we have to. */
export const ACCEPTED_FILE_TYPES =
  ".txt,.md,.markdown,text/plain,text/markdown";

const extensionOf = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
};

/**
 * The filename without its extension, as a title candidate.
 *
 * FEATURE_ARCHITECTURE.md §2 takes the title from a heading or the filename. The
 * heading wins when the converter finds one; this is the fallback, and it is
 * also all a `.txt` file can offer.
 */
export const titleFromFilename = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  const stem = dot === -1 ? filename : filename.slice(0, dot);
  return stem.replace(/[_-]+/gu, " ").trim();
};

/**
 * Read a file, or say why not.
 *
 * The size check runs against `file.size` — the real byte count on disk —
 * **before** any read is started. Checking after decoding would mean a 50 MB
 * file is pulled into memory and converted to a string first, which is the cost
 * the limit exists to avoid, and on a phone that is the difference between a
 * rejection and a crashed tab.
 */
export const readImportFile = async (file: File): Promise<ImportResult> => {
  const extension = extensionOf(file.name);
  const kind = EXTENSIONS[extension];

  // Extension first: no point measuring or reading something we will refuse.
  // The picker's `accept` already filters, but a drop event does not, and
  // neither does a file renamed to `.txt` — hence the decode check below too.
  if (kind === undefined) {
    return {
      ok: false,
      rejection: { code: "UNSUPPORTED_TYPE", filename: file.name, extension },
    };
  }

  if (file.size > TEXT.maxRawFileBytes) {
    return {
      ok: false,
      rejection: {
        code: "FILE_TOO_LARGE",
        bytes: file.size,
        limit: TEXT.maxRawFileBytes,
      },
    };
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    return {
      ok: false,
      rejection: { code: "UNREADABLE", filename: file.name },
    };
  }

  // `fatal: true` is the whole reason this is not `file.text()`. The default
  // decoder replaces every invalid byte with U+FFFD and reports nothing, so a
  // Windows-1252 or UTF-16 file would import as text peppered with replacement
  // characters — which then gets synthesized, and nobody finds out until they
  // hear it. Throwing is the only way to tell the author their file is not
  // UTF-8.
  //
  // `ignoreBOM: false` is the default and is wanted: the decoder strips a
  // leading BOM, and `normalizeText` strips any that survives.
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { ok: true, kind, filename: file.name, content };
  } catch {
    return { ok: false, rejection: { code: "NOT_UTF8", filename: file.name } };
  }
};

/** Message for one rejection. Beside the rule, so the wording cannot drift. */
export const describeRejection = (rejection: ImportRejection): string => {
  switch (rejection.code) {
    case "UNSUPPORTED_TYPE":
      return rejection.extension === ""
        ? `“${rejection.filename}” has no file extension. Import a .txt or .md file.`
        : `.${rejection.extension} files are not supported. Import a .txt or .md file, or paste the text directly.`;
    case "FILE_TOO_LARGE":
      return `That file is ${(rejection.bytes / 1024 / 1024).toFixed(1)} MB, over the ${(rejection.limit / 1024 / 1024).toFixed(0)} MB limit. Split it, or paste a section.`;
    case "NOT_UTF8":
      return `“${rejection.filename}” is not valid UTF-8 text. Re-save it as UTF-8 — importing it as-is would replace the characters it could not read.`;
    case "UNREADABLE":
      return `“${rejection.filename}” could not be read. It may have been moved or renamed.`;
  }
};
