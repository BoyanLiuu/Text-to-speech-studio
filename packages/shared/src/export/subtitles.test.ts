import { describe, expect, it } from "vitest";
import { audioExtensionFor, buildManifest, safeFilename } from "./manifest.ts";
import { exportAvailability, zipContents } from "./plan.ts";
import { buildCues, toSrt, toVtt } from "./subtitles.ts";

/**
 * Every rule §6 states about subtitles, and each one is "do not invent timing"
 * wearing a different hat.
 */

const mark = (startMs: number, text: string) => ({ startMs, text });

describe("buildCues", () => {
  it("ends each cue where the next begins", () => {
    const { cues } = buildCues(
      [mark(0, "One."), mark(1_000, "Two."), mark(2_500, "Three.")],
      4_000,
    );
    expect(cues).toEqual([
      { startMs: 0, endMs: 1_000, text: "One." },
      { startMs: 1_000, endMs: 2_500, text: "Two." },
      { startMs: 2_500, endMs: 4_000, text: "Three." },
    ]);
  });

  it("drops the last cue when the duration is unknown", () => {
    // §6: "do not invent end duration". The alternative is a made-up tail that
    // looks exactly as authoritative as a measured one.
    const { cues, dropped } = buildCues(
      [mark(0, "One."), mark(1_000, "Two.")],
      0,
    );
    expect(cues).toHaveLength(1);
    expect(cues[0].endMs).toBe(1_000);
    expect(dropped).toBe(1);
  });

  it("drops a cue that starts past the end of the audio", () => {
    const { cues, dropped } = buildCues(
      [mark(0, "One."), mark(9_000, "Two.")],
      5_000,
    );
    expect(cues).toHaveLength(1);
    expect(dropped).toBe(1);
  });

  it("merges marks sharing a timestamp instead of emitting an empty cue", () => {
    // Equal times are real. A zero-length cue is not displayable, and keeping
    // only the last would silently lose text — so they fold into one, in order.
    const { cues } = buildCues(
      [
        mark(1_000, "First half."),
        mark(1_000, "Second half."),
        mark(3_000, "Next."),
      ],
      4_000,
    );
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({
      startMs: 1_000,
      endMs: 3_000,
      text: "First half. Second half.",
    });
  });

  it("sorts marks that arrive out of order", () => {
    const { cues } = buildCues([mark(2_000, "Two."), mark(0, "One.")], 3_000);
    expect(cues.map((cue) => cue.text)).toEqual(["One.", "Two."]);
  });

  it("ignores marks with no text", () => {
    // Whitespace-only is not a caption, and an empty cue body makes the next
    // line read as the start of a new cue.
    const { cues } = buildCues([mark(0, "   "), mark(1_000, "Real.")], 2_000);
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toBe("Real.");
  });

  it("ignores a negative or non-finite start", () => {
    const { cues } = buildCues(
      [mark(-1, "Before."), mark(Number.NaN, "Nowhere."), mark(0, "Real.")],
      1_000,
    );
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toBe("Real.");
  });

  it("returns nothing for no marks", () => {
    expect(buildCues([], 5_000)).toEqual({ cues: [], dropped: 0 });
  });

  it("never produces a cue whose end is not after its start", () => {
    // The invariant the whole module exists to hold, over a hostile input.
    const { cues } = buildCues(
      [
        mark(0, "a"),
        mark(0, "b"),
        mark(100, "c"),
        mark(100, "d"),
        mark(5_000, "e"),
        mark(4_999, "f"),
      ],
      5_000,
    );
    for (const cue of cues) expect(cue.endMs).toBeGreaterThan(cue.startMs);
  });
});

describe("toSrt", () => {
  const { cues } = buildCues([mark(0, "One."), mark(1_500, "Two.")], 3_000);

  it("numbers cues from one, with comma milliseconds", () => {
    expect(toSrt(cues)).toBe(
      [
        "1",
        "00:00:00,000 --> 00:00:01,500",
        "One.",
        "",
        "2",
        "00:00:01,500 --> 00:00:03,000",
        "Two.",
        "",
      ].join("\r\n"),
    );
  });

  it("numbers only the cues that survived", () => {
    // A file with gaps in its numbering is malformed. Dropped cues are reported
    // by `buildCues`, not represented by a hole here.
    const partial = buildCues([mark(0, "One."), mark(1_000, "Two.")], 0);
    expect(toSrt(partial.cues)).toContain("1\r\n");
    expect(toSrt(partial.cues)).not.toContain("2\r\n");
  });

  it("formats hours, minutes and milliseconds", () => {
    // Every field is zero-padded and milliseconds to three digits. A player
    // reading `0:1:1,7` either rejects the file or mis-times the cue, and the
    // fixture is 94 seconds long so no test over it exercises the hours field.
    expect(
      toSrt([{ startMs: 3_661_007, endMs: 3_661_500, text: "x" }]),
    ).toContain("01:01:01,007 --> 01:01:01,500");
  });

  it("collapses a line break inside a sentence", () => {
    // A blank line terminates a cue, so a sentence spanning a paragraph break
    // would parse as two truncated cues. Losing the break is the lesser harm.
    expect(toSrt([{ startMs: 0, endMs: 1, text: "One\n\ntwo." }])).toContain(
      "One two.",
    );
  });

  it("removes the cue delimiter from text", () => {
    // `-->` in a sentence makes the following line read as new cue timings.
    expect(toSrt([{ startMs: 0, endMs: 1, text: "a --> b" }])).not.toMatch(
      /^a --> b$/m,
    );
  });

  it("returns an empty string for no cues", () => {
    expect(toSrt([])).toBe("");
  });
});

describe("toVtt", () => {
  const { cues } = buildCues([mark(0, "One."), mark(1_500, "Two.")], 3_000);

  it("writes the header and dot milliseconds", () => {
    expect(toVtt(cues)).toBe(
      [
        "WEBVTT",
        "",
        "00:00:00.000 --> 00:00:01.500",
        "One.",
        "",
        "00:00:01.500 --> 00:00:03.000",
        "Two.",
        "",
      ].join("\n"),
    );
  });

  it("escapes the characters a cue payload treats as markup", () => {
    // WebVTT cue text may contain tags, so an unescaped `<` in a sentence is
    // parsed as the start of one and the rest of the sentence disappears.
    const text = toVtt([{ startMs: 0, endMs: 1, text: "a < b & c > d" }]);
    expect(text).toContain("a &lt; b &amp; c &gt; d");
  });

  it("escapes an ampersand before the angle brackets it introduces", () => {
    // Order matters: escaping `<` first would turn "&lt;" into "&amp;lt;".
    expect(toVtt([{ startMs: 0, endMs: 1, text: "&lt;" }])).toContain(
      "&amp;lt;",
    );
  });

  it("has a header even with no cues", () => {
    // A VTT file without `WEBVTT` is not a VTT file, including an empty one.
    expect(toVtt([])).toBe("WEBVTT\n");
  });

  it("uses dots where SRT uses commas", () => {
    expect(toVtt(cues)).not.toContain(",");
    expect(toSrt(cues)).not.toMatch(/\d\.\d{3}/);
  });
});

describe("exportAvailability", () => {
  const base = {
    capability: "FULL" as const,
    hasAudio: true,
    sentenceCueCount: 15,
    durationMs: 94_105,
  };

  it("always offers the text", () => {
    // The one asset that needs no provider. A reader who has lost the audio
    // still has the words.
    expect(
      exportAvailability("text", {
        ...base,
        hasAudio: false,
        sentenceCueCount: 0,
        durationMs: 0,
      }).available,
    ).toBe(true);
  });

  it("refuses audio when there is no file, and says why", () => {
    const verdict = exportAvailability("audio", { ...base, hasAudio: false });
    expect(verdict.available).toBe(false);
    expect(verdict.reason).toMatch(/no audio file/);
  });

  it("refuses subtitles without timing data", () => {
    expect(
      exportAvailability("srt", { ...base, sentenceCueCount: 0 }).available,
    ).toBe(false);
  });

  it("refuses subtitles without a known duration", () => {
    // §6 needs both. Without a duration the last cue has no honest end, and a
    // subtitle file missing its final line is worse than none.
    const verdict = exportAvailability("vtt", { ...base, durationMs: 0 });
    expect(verdict.available).toBe(false);
    expect(verdict.reason).toMatch(/length/);
  });

  it("refuses an archive that would hold only the text", () => {
    // A zip containing one text file is a worse download than the text.
    expect(
      exportAvailability("zip", {
        ...base,
        hasAudio: false,
        sentenceCueCount: 0,
      }).available,
    ).toBe(false);
  });

  it("offers an archive once there is audio or marks", () => {
    expect(
      exportAvailability("zip", { ...base, sentenceCueCount: 0 }).available,
    ).toBe(true);
    expect(
      exportAvailability("zip", { ...base, hasAudio: false }).available,
    ).toBe(true);
  });

  it("puts exactly the available formats in the archive", () => {
    expect(zipContents(base)).toEqual(["audio", "text", "marks", "srt", "vtt"]);
    expect(zipContents({ ...base, durationMs: 0 })).toEqual([
      "audio",
      "text",
      "marks",
    ]);
    expect(
      zipContents({ ...base, hasAudio: false, sentenceCueCount: 0 }),
    ).toEqual(["text"]);
  });
});

describe("safeFilename", () => {
  it("keeps an ordinary title", () => {
    // The baseline the other cases are departures from: sanitizing must not
    // mangle a title that was already fine, or every download gets a worse name
    // than it needed.
    expect(safeFilename("Reading Along", "mp3")).toBe("Reading Along.mp3");
  });

  it("removes the characters a filesystem refuses", () => {
    expect(safeFilename('a/b\\c:d*e?f"g<h>i|j', "txt")).toBe(
      "a b c d e f g h i j.txt",
    );
  });

  it("strips leading and trailing dots and spaces", () => {
    // A leading dot hides the file on Unix; a trailing one is dropped silently
    // by Windows, which makes "report." and "report" the same file.
    expect(safeFilename("  ..report..  ", "srt")).toBe("report.srt");
  });

  it("falls back rather than producing a bare extension", () => {
    expect(safeFilename("///", "vtt")).toBe("recording.vtt");
    expect(safeFilename("", "vtt")).toBe("recording.vtt");
  });

  it("avoids the Windows device names", () => {
    // `CON.mp3` still addresses the console device, extension or not.
    expect(safeFilename("CON", "mp3")).toBe("recording.mp3");
    expect(safeFilename("lpt1", "mp3")).toBe("recording.mp3");
  });

  it("truncates a very long title", () => {
    expect(safeFilename("x".repeat(500), "txt").length).toBeLessThanOrEqual(84);
  });

  it("does not leave a trailing dot behind after truncating", () => {
    // The strip used to run before the slice, so a cut landing just after a dot
    // put it back. Windows drops a trailing stem dot, which makes `report.` and
    // `report` the same file — the collision the strip exists to prevent.
    const name = safeFilename(`${"A".repeat(79)}.B`, "txt");
    expect(name).not.toContain("..");
    expect(name.endsWith(".txt")).toBe(true);
  });
});

describe("buildManifest", () => {
  const input = {
    title: "Reading Along",
    languageCode: "en-US",
    voice: "macos:Samantha",
    engine: "macos-say",
    durationMs: 94_105,
    files: ["audio.m4a", "document.txt"],
    synthetic: true,
    exportedAt: "2026-12-17T09:00:00.000Z",
  };

  it("records an unknown duration as null, not zero", () => {
    // "Not known" and "zero length" are different facts, and a reader of this
    // file cannot tell them apart from a 0.
    expect(buildManifest({ ...input, durationMs: 0 }).durationMs).toBeNull();
    expect(buildManifest(input).durationMs).toBe(94_105);
  });

  it("states the timing policy", () => {
    // Without it these files invite being treated as authored captions.
    expect(buildManifest(input).timingPolicy).toMatch(
      /not professionally timed/,
    );
  });

  it("carries no identifiers, URLs or secrets", () => {
    // §6 forbids them by name. A manifest outlives the session — it gets
    // committed, emailed and pasted into issues.
    const json = JSON.stringify(buildManifest(input));
    expect(json).not.toMatch(/https?:/);
    expect(json).not.toMatch(/\b(ver|doc|job)_/);
  });

  it("lists exactly the files in the archive", () => {
    // The manifest is read later by someone who cannot see the archive. Naming
    // a file that is not there, or omitting one that is, sends them looking for
    // something that does not exist.
    expect(buildManifest(input).files).toEqual(["audio.m4a", "document.txt"]);
  });
});

describe("audioExtensionFor", () => {
  it("reads the extension from a plain path", () => {
    expect(audioExtensionFor("/fixtures/reading-along/audio.m4a")).toBe("m4a");
  });

  it("does not let a signed URL's query string into the filename", () => {
    // `url.split(".").pop()` returns `mp3?X-Amz-Signature=…` here, and that
    // string became the download's name, the ZIP entry name and an entry in
    // `manifest.json`'s `files` — a credential written into the one file §6
    // states must carry no URLs or secrets.
    const signed =
      "https://bucket.s3.amazonaws.com/owner/audio.mp3?X-Amz-Signature=deadbeef&X-Amz-Expires=900";
    expect(signed.split(".").pop()).toContain("X-Amz-Signature");
    expect(audioExtensionFor(signed)).toBe("mp3");
  });

  it("gets the right extension from a signed URL, not just a safe one", () => {
    // The case that makes parsing load-bearing rather than belt-and-braces.
    // Splitting the whole URL yields `m4a?token=1`, which the allowlist rejects
    // — safe, but then the fixture's AAC audio downloads named `.mp3` and stops
    // opening. Parsing the path gets it right.
    expect(
      audioExtensionFor("https://e.com/a/audio.m4a?token=1&expires=900"),
    ).toBe("m4a");
  });

  it("falls back for a path with no extension", () => {
    // Splitting the whole URL on dots returns `com/api/audio/abc` here, which
    // would create directories inside the archive.
    expect(audioExtensionFor("https://example.com/api/audio/abc")).toBe("mp3");
  });

  it("refuses an extension that is not a playable audio format", () => {
    // A wrong-but-safe name costs a rename; a trusted one costs whatever the
    // server chose to put there.
    expect(audioExtensionFor("https://example.com/a/payload.html")).toBe("mp3");
    expect(audioExtensionFor("https://example.com/a/x.exe")).toBe("mp3");
  });

  it("accepts the formats a browser will actually play", () => {
    for (const extension of ["mp3", "m4a", "aac", "ogg", "opus", "wav"]) {
      expect(audioExtensionFor(`https://e.com/a/x.${extension}`)).toBe(
        extension,
      );
    }
  });

  it("handles an absent URL and an unparseable one", () => {
    expect(audioExtensionFor(null)).toBe("mp3");
    expect(audioExtensionFor("::::")).toBe("mp3");
  });
});
