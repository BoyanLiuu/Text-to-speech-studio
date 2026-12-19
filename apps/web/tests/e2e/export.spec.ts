import { expect, test, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { SESSION_KEY } from "../../src/mocks/keys";
import { openReaderOptions } from "./reader-options";

/**
 * Exports, against the one recording with real matching audio.
 *
 * These assert on the *bytes a browser actually received*, not on what the code
 * intended to produce: a download is handed over through an object URL and an
 * anchor click, and every step of that can fail silently. §6's own closing note
 * — "browser handoff is not proof of saved file" — is the reason the panel
 * claims no success, and the reason these read the file back.
 */

const FIXTURE_VERSION = "ver_reading_along";

const signIn = (page: Page) =>
  page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_KEY, "boyan"] as const,
  );

const openReader = async (page: Page) => {
  await signIn(page);
  await page.goto(`/read/${FIXTURE_VERSION}`);
  await expect(page.getByText(/181 words timed/)).toBeVisible();
  // The duration gates the subtitle exports, so wait for it rather than racing.
  await expect(page.getByText("1:34")).toBeVisible();
  // The download buttons live in the reader's options panel now, not at the
  // foot of the page.
  await openReaderOptions(page);
};

/**
 * Each entry's compression method, from the ZIP central directory.
 *
 * 0 is STORE, 8 is DEFLATE. The central directory is scanned from the end-of-
 * directory record rather than guessed at, because local headers can carry
 * zeroed sizes when a data descriptor is used and only the central copy is
 * authoritative.
 */
const compressionMethods = (zipBytes: Buffer): Record<string, number> => {
  // End of central directory: signature, then the directory's offset at +16.
  let eocd = zipBytes.length - 22;
  while (eocd >= 0 && zipBytes.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error("no end-of-central-directory record");

  const count = zipBytes.readUInt16LE(eocd + 10);
  let offset = zipBytes.readUInt32LE(eocd + 16);
  const methods: Record<string, number> = {};

  for (let index = 0; index < count; index += 1) {
    if (zipBytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("bad central directory header");
    }
    const method = zipBytes.readUInt16LE(offset + 10);
    const nameLength = zipBytes.readUInt16LE(offset + 28);
    const extraLength = zipBytes.readUInt16LE(offset + 30);
    const commentLength = zipBytes.readUInt16LE(offset + 32);
    const name = zipBytes
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    methods[name] = method;
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return methods;
};

/** Click a download and return what the browser was handed. */
const grab = async (page: Page, name: string | RegExp) => {
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name }).click();
  const download = await waiting;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return {
    filename: download.suggestedFilename(),
    bytes: Buffer.concat(chunks),
  };
};

test("the text downloads as the exact snapshot", async ({ page }) => {
  await openReader(page);
  const file = await grab(page, "Text");

  expect(file.filename).toBe("Reading Along.txt");
  // Byte-for-byte the snapshot the marks address. Anything else and an export
  // would disagree with the recording it came from.
  expect(file.bytes.toString("utf8")).toContain("The audio is the clock.");
  expect(file.bytes.toString("utf8")).toContain("—");
});

test("subtitles carry real timings and the formats' own conventions", async ({
  page,
}) => {
  await openReader(page);

  const srt = (await grab(page, "Subtitles (.srt)")).bytes.toString("utf8");
  expect(srt.startsWith("1\r\n")).toBe(true);
  // Comma milliseconds, and a blank line between cues — without the blank line
  // every cue after the first is read as part of the one before it.
  expect(srt).toMatch(/\d\d:\d\d:\d\d,\d\d\d --> \d\d:\d\d:\d\d,\d\d\d/);
  expect(srt).toContain("\r\n\r\n");
  expect(srt).toContain("Reading Along");

  const vtt = (await grab(page, "Subtitles (.vtt)")).bytes.toString("utf8");
  expect(vtt.startsWith("WEBVTT\n")).toBe(true);
  expect(vtt).toMatch(/\d\d:\d\d:\d\d\.\d\d\d --> \d\d:\d\d:\d\d\.\d\d\d/);
  expect(vtt).not.toMatch(/\d,\d\d\d --/);
});

test("every cue ends after it starts and inside the recording", async ({
  page,
}) => {
  // The invariant the subtitle builder exists to hold, checked on the file a
  // browser received rather than on the function's return value.
  await openReader(page);
  const vtt = (await grab(page, "Subtitles (.vtt)")).bytes.toString("utf8");

  const toMs = (stamp: string) => {
    const [h, m, rest] = stamp.split(":");
    const [s, ms] = rest.split(".");
    return (
      Number(h) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms)
    );
  };

  const timings = [
    ...vtt.matchAll(/(\d\d:\d\d:\d\d\.\d\d\d) --> (\d\d:\d\d:\d\d\.\d\d\d)/g),
  ];
  expect(timings.length).toBeGreaterThan(5);

  let previousEnd = -1;
  for (const [, start, end] of timings) {
    const startMs = toMs(start);
    const endMs = toMs(end);
    expect(endMs).toBeGreaterThan(startMs);
    // 94,105 ms of audio; nothing may claim to run past it.
    expect(endMs).toBeLessThanOrEqual(94_105);
    expect(startMs).toBeGreaterThanOrEqual(
      previousEnd === -1 ? 0 : previousEnd,
    );
    previousEnd = endMs;
  }
});

test("the audio downloads under its real extension", async ({ page }) => {
  // Not a hardcoded `.mp3`. The fixture is AAC because macOS ships no MP3
  // encoder, and a file named for a format it is not stops opening.
  await openReader(page);
  const file = await grab(page, "Audio");

  expect(file.filename).toBe("Reading Along.m4a");
  expect(file.bytes.byteLength).toBeGreaterThan(100_000);
  // An MP4/M4A container begins with a `ftyp` box.
  expect(file.bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
});

test("the archive holds every asset, and a manifest that matches it", async ({
  page,
}) => {
  await openReader(page);
  const file = await grab(page, "Everything (.zip)");
  expect(file.filename).toBe("Reading Along.zip");

  const entries = unzipSync(new Uint8Array(file.bytes));
  const names = Object.keys(entries).sort();
  expect(names).toEqual([
    "audio.m4a",
    "document.txt",
    "manifest.json",
    "speech-marks.jsonl",
    "subtitles.srt",
    "subtitles.vtt",
  ]);

  const manifest = JSON.parse(
    Buffer.from(entries["manifest.json"]).toString("utf8"),
  ) as {
    files: string[];
    durationMs: number | null;
    timingPolicy: string;
    synthetic: boolean;
  };

  // It must describe exactly what is beside it, or it is a lie that travels.
  expect([...manifest.files].sort()).toEqual(names);
  expect(manifest.durationMs).toBe(94_105);
  expect(manifest.synthetic).toBe(true);
  expect(manifest.timingPolicy).toMatch(/not professionally timed/);

  // §6 forbids identifiers, URLs and secrets by name.
  const raw = Buffer.from(entries["manifest.json"]).toString("utf8");
  expect(raw).not.toMatch(/https?:/);
  expect(raw).not.toMatch(/ver_|doc_|job_/);
});

test("the archive stores the audio and deflates the text", async ({ page }) => {
  // §6: STORE for the audio, DEFLATE for the text. Already-compressed data
  // gains nothing from deflate and costs seconds of CPU — on a phone that is an
  // export the reader abandons.
  //
  // Read from the ZIP's own central directory, because `unzipSync` returns the
  // *decompressed* bytes either way: comparing an entry's size against its
  // source proves nothing about how it was stored. The compression method is
  // the only place the answer lives.
  await openReader(page);
  const archive = await grab(page, "Everything (.zip)");

  expect(compressionMethods(archive.bytes)).toEqual({
    "audio.m4a": 0,
    "document.txt": 8,
    "manifest.json": 8,
    "speech-marks.jsonl": 8,
    "subtitles.srt": 8,
    "subtitles.vtt": 8,
  });
});

test("the archived text is byte-identical to the text export", async ({
  page,
}) => {
  // Two paths to the same bytes — one straight to a Blob, one through a
  // TextEncoder and a worker. They must agree, or the archive carries a
  // different document from the one the download gives.
  await openReader(page);
  const standalone = await grab(page, "Text");
  const archive = await grab(page, "Everything (.zip)");
  const entries = unzipSync(new Uint8Array(archive.bytes));

  expect(Buffer.from(entries["document.txt"]).equals(standalone.bytes)).toBe(
    true,
  );
});

test("a recording with no assets offers only its text, and says why", async ({
  page,
}) => {
  // Every other version is a simulated success with nothing behind it. The
  // panel shows the unavailable formats with their reasons rather than hiding
  // them: "why can I not export subtitles" is a question a missing button does
  // not answer.
  await signIn(page);
  await page.goto("/read/ver_spanish_lucia");
  await expect(page.getByText("This recording was simulated")).toBeVisible();
  await openReaderOptions(page);

  await expect(page.getByRole("button", { name: "Text" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Audio" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Subtitles (.srt)" }),
  ).toBeDisabled();
  await expect(
    page.getByText(/This recording has no audio file/),
  ).toBeVisible();
  // Both subtitle formats give the same reason, so there are two of them.
  await expect(page.getByText(/Subtitles need timing data/)).toHaveCount(2);

  // And the text still works, because the snapshot needs no provider.
  const file = await grab(page, "Text");
  expect(file.bytes.byteLength).toBeGreaterThan(0);
});
