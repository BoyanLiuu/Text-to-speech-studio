import { progressKey } from "@/mocks/keys";
import { beforeEach, describe, expect, it } from "vitest";
import {
  readProgress,
  resumePosition,
  writeProgress,
  type ReadingProgress,
} from "./reading-progress";

/**
 * The rules about when a saved position is worth keeping and worth restoring.
 *
 * Every one of these is a judgement that shows up as a bug if it is wrong in the
 * permissive direction: resuming four seconds from the end, resuming into audio
 * that has been replaced, or overwriting a real position with nearly zero
 * because someone opened the page and left.
 */

const USER = "user_mock_boyan";
const VERSION = "ver_reading_along";

const progress = (over: Partial<ReadingProgress> = {}): ReadingProgress => ({
  positionMs: 40_000,
  durationMs: 94_105,
  updatedAt: "2026-12-16T21:00:00.000Z",
  ...over,
});

describe("writeProgress", () => {
  beforeEach(() => window.localStorage.clear());

  it("stores a position worth coming back to", () => {
    expect(writeProgress(USER, VERSION, progress())).toBe(true);
    expect(readProgress(USER, VERSION)).toEqual(progress());
  });

  it("refuses to store a position barely into the recording", () => {
    // Opening a recording, hearing two seconds and leaving should not mean the
    // next visit opens two seconds in with a "resumed" notice.
    expect(writeProgress(USER, VERSION, progress({ positionMs: 2_000 }))).toBe(
      false,
    );
    expect(readProgress(USER, VERSION)).toBeNull();
  });

  it("clears a position near the end rather than storing it", () => {
    // Played to the end means start over next time. Resuming four seconds from
    // the end gives the reader a few words and then silence.
    writeProgress(USER, VERSION, progress());
    expect(writeProgress(USER, VERSION, progress({ positionMs: 92_000 }))).toBe(
      false,
    );
    expect(readProgress(USER, VERSION)).toBeNull();
  });

  it("keeps positions for two accounts apart", () => {
    // Two people share a laptop and have different places in the same
    // recording, which is why this is scoped by account while the font size is
    // not.
    writeProgress(USER, VERSION, progress({ positionMs: 40_000 }));
    writeProgress("user_mock_dana", VERSION, progress({ positionMs: 70_000 }));
    expect(readProgress(USER, VERSION)?.positionMs).toBe(40_000);
    expect(readProgress("user_mock_dana", VERSION)?.positionMs).toBe(70_000);
  });
});

describe("readProgress", () => {
  beforeEach(() => window.localStorage.clear());

  it("returns null for an absent position", () => {
    expect(readProgress(USER, VERSION)).toBeNull();
  });

  it("rejects a stored value of the wrong shape", () => {
    // This key is unversioned by design, so the code reading it is not
    // necessarily the code that wrote it. A position restored from a stale shape
    // would seek the audio somewhere arbitrary the moment the reader opened.
    window.localStorage.setItem(
      progressKey(USER, VERSION),
      JSON.stringify({ position: 40_000 }),
    );
    expect(readProgress(USER, VERSION)).toBeNull();
  });

  it("rejects an unparseable value", () => {
    window.localStorage.setItem(progressKey(USER, VERSION), "{ not json");
    expect(readProgress(USER, VERSION)).toBeNull();
  });

  it("rejects a negative or non-finite position", () => {
    for (const positionMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      window.localStorage.setItem(
        progressKey(USER, VERSION),
        JSON.stringify({ ...progress(), positionMs }),
      );
      expect(readProgress(USER, VERSION)).toBeNull();
    }
  });
});

describe("resumePosition", () => {
  it("returns a position that fits the recording", () => {
    expect(resumePosition(progress(), 94_105)).toBe(40_000);
  });

  it("returns null when there is nothing saved", () => {
    expect(resumePosition(null, 94_105)).toBeNull();
  });

  it("refuses a position whose recording has a different length", () => {
    // The check that stops a replaced asset stranding the reader. The saved
    // duration disagreeing means the two do not describe the same audio, and
    // the old position means nothing about the new one.
    expect(resumePosition(progress({ durationMs: 60_000 }), 94_105)).toBeNull();
  });

  it("tolerates a sub-second difference in reported duration", () => {
    // Browsers disagree with each other about an encoded file's duration by a
    // few milliseconds, and treating that as a different recording would throw
    // away every position on a browser change.
    expect(resumePosition(progress({ durationMs: 94_600 }), 94_105)).toBe(
      40_000,
    );
  });

  it("refuses a position near the end", () => {
    expect(resumePosition(progress({ positionMs: 92_000 }), 94_105)).toBeNull();
  });

  it("refuses a position barely into the recording", () => {
    expect(resumePosition(progress({ positionMs: 2_000 }), 94_105)).toBeNull();
  });

  it("accepts any position when the duration is not yet known", () => {
    // Metadata has not loaded. Refusing here would mean never resuming on a
    // slow connection, which is the case resuming is most useful in.
    expect(resumePosition(progress(), 0)).toBe(40_000);
  });
});
