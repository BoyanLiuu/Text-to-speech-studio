import { TEXT } from "@readalong/shared/limits";
import { normalizeText } from "@readalong/shared/text";
import { describe, expect, it, vi } from "vitest";
import { readImportFile, titleFromFilename } from "./read-file";

/**
 * `File` in jsdom supports `arrayBuffer()`, so these exercise the real decoder
 * rather than a stub of it — which matters, because the behaviour under test is
 * precisely what `TextDecoder` does with bytes it cannot read.
 */
const fileOf = (name: string, bytes: Uint8Array | string): File =>
  new File([typeof bytes === "string" ? bytes : (bytes as BlobPart)], name);

/** A file that reports a size without allocating one. */
const hugeFile = (name: string, size: number): File => {
  const file = fileOf(name, "small");
  Object.defineProperty(file, "size", { value: size });
  return file;
};

const rejected = async (file: File) => {
  const result = await readImportFile(file);
  if (result.ok) throw new Error("expected the file to be rejected");
  return result.rejection;
};

describe("accepted types", () => {
  it("reads .txt as plain text", async () => {
    const result = await readImportFile(fileOf("notes.txt", "Hello"));
    expect(result).toMatchObject({ ok: true, kind: "text", content: "Hello" });
  });

  it("reads .md and .markdown as markdown", async () => {
    await expect(readImportFile(fileOf("a.md", "# H"))).resolves.toMatchObject({
      kind: "markdown",
    });
    await expect(
      readImportFile(fileOf("a.markdown", "# H")),
    ).resolves.toMatchObject({ kind: "markdown" });
  });

  it("ignores extension case", async () => {
    // A file from Windows is as likely to be `.TXT`. Rejecting it for the case
    // of its extension is a refusal nobody can act on.
    await expect(
      readImportFile(fileOf("NOTES.TXT", "x")),
    ).resolves.toMatchObject({ ok: true, kind: "text" });
  });

  it("refuses anything else by extension", async () => {
    expect(await rejected(fileOf("book.pdf", "%PDF"))).toMatchObject({
      code: "UNSUPPORTED_TYPE",
      extension: "pdf",
    });
    expect(await rejected(fileOf("README", "x"))).toMatchObject({
      code: "UNSUPPORTED_TYPE",
      extension: "",
    });
  });
});

describe("size", () => {
  it("refuses an oversize file", async () => {
    expect(
      await rejected(hugeFile("big.txt", TEXT.maxRawFileBytes + 1)),
    ).toMatchObject({ code: "FILE_TOO_LARGE", limit: TEXT.maxRawFileBytes });
  });

  it("accepts a file exactly at the limit", async () => {
    // Off-by-one at the boundary, in the direction that refuses valid work.
    const file = hugeFile("exact.txt", TEXT.maxRawFileBytes);
    await expect(readImportFile(file)).resolves.toMatchObject({ ok: true });
  });

  it("checks the size before reading anything", async () => {
    // The bug: measuring after decode. A 50 MB file is then pulled into memory
    // and turned into a string first — the exact cost the limit exists to
    // avoid, and on a phone the difference between a rejection and a dead tab.
    const file = hugeFile("big.txt", TEXT.maxRawFileBytes * 50);
    const read = vi.spyOn(file, "arrayBuffer");

    await rejected(file);

    expect(read).not.toHaveBeenCalled();
  });

  it("checks the type before measuring or reading", async () => {
    const file = hugeFile("big.pdf", TEXT.maxRawFileBytes * 50);
    const read = vi.spyOn(file, "arrayBuffer");

    expect(await rejected(file)).toMatchObject({ code: "UNSUPPORTED_TYPE" });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("decoding", () => {
  it("refuses bytes that are not valid UTF-8", async () => {
    // The bug this prevents is silent, which is why it is the one that matters:
    // the default decoder replaces every unreadable byte with U+FFFD and
    // reports nothing. A Windows-1252 file would import as text peppered with
    // replacement characters, get synthesized, and nobody would find out until
    // they heard it. 0x93 and 0x94 are cp1252 smart quotes — the single most
    // common way a real document arrives in the wrong encoding.
    const cp1252 = new Uint8Array([0x48, 0x93, 0x69, 0x94]);

    expect(await rejected(fileOf("smart.txt", cp1252))).toMatchObject({
      code: "NOT_UTF8",
    });
  });

  it("decodes a UTF-16 ASCII file, which normalization then rejects", async () => {
    // Worth knowing, and not what I assumed: **strict UTF-8 decoding does not
    // catch a UTF-16 file whose content is ASCII.** UTF-16LE "Hi" is
    // 48 00 69 00, and 0x00 is a perfectly valid UTF-8 byte, so the decoder
    // succeeds and hands back "H\0i\0".
    //
    // What catches it is the next stage: NUL is a forbidden control, so
    // `normalizeText` refuses the text and the editor reports the positions.
    // Two layers, and this one is not the one that fires — asserting both ends
    // here so nobody later "simplifies" the control check believing the decoder
    // already covers it.
    const utf16 = new Uint8Array([0x48, 0x00, 0x69, 0x00]);
    const result = await readImportFile(fileOf("wide.txt", utf16));

    expect(result).toMatchObject({ ok: true, content: "H\u0000i\u0000" });

    const normalized = normalizeText(result.ok ? result.content : "");
    expect(normalized.ok).toBe(false);
    if (normalized.ok) return;
    expect(normalized.issues.map((issue) => issue.code)).toEqual([
      "FORBIDDEN_CONTROL",
      "FORBIDDEN_CONTROL",
    ]);
  });

  it("refuses a UTF-16 file with non-ASCII content at the decoder", async () => {
    // The case the decoder *does* catch: UTF-16LE "é" is E9 00, and 0xE9 starts
    // a three-byte UTF-8 sequence that 0x00 cannot continue.
    const utf16 = new Uint8Array([0xe9, 0x00, 0x48, 0x00]);
    expect(await rejected(fileOf("wide.txt", utf16))).toMatchObject({
      code: "NOT_UTF8",
    });
  });

  it("accepts multibyte UTF-8 unchanged", async () => {
    const result = await readImportFile(fileOf("jp.txt", "日本語 café 😀"));
    expect(result).toMatchObject({ ok: true, content: "日本語 café 😀" });
  });

  it("strips a leading BOM during decode", async () => {
    // `TextDecoder` removes it, and `normalizeText` removes any that survives.
    // Asserted so that the double handling is deliberate rather than accidental.
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x48, 0x69]);
    const result = await readImportFile(fileOf("bom.txt", withBom));
    expect(result).toMatchObject({ ok: true, content: "Hi" });
  });

  it("reports an unreadable file rather than throwing", async () => {
    // A file moved or revoked between the drop and the read. An exception from
    // a drop handler would take the editor down with the import.
    const file = fileOf("gone.txt", "x");
    vi.spyOn(file, "arrayBuffer").mockRejectedValue(
      new DOMException("not found", "NotFoundError"),
    );

    expect(await rejected(file)).toMatchObject({ code: "UNREADABLE" });
  });
});

describe("titleFromFilename", () => {
  it("drops the extension and tidies separators", () => {
    expect(titleFromFilename("meditations-book-two.md")).toBe(
      "meditations book two",
    );
    expect(titleFromFilename("my_notes.txt")).toBe("my notes");
    expect(titleFromFilename("plain")).toBe("plain");
  });

  it("keeps dots inside the name", () => {
    // Only the last dot is the extension. `v1.2.notes.txt` is not `v1`.
    expect(titleFromFilename("v1.2.notes.txt")).toBe("v1.2.notes");
  });
});
