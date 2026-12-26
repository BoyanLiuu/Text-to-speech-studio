import { describe, expect, it } from "vitest";
import type {
  AudioVersion,
  DocumentSummary,
  JobSummary,
} from "../contracts/index.ts";
import { deriveStorageBreakdown, reclaimableBytes } from "./breakdown.ts";
import { deriveLedger, outstandingFromLedger } from "./ledger.ts";

/**
 * The arithmetic behind "can I generate right now, and if not what do I delete".
 *
 * Both of these have a history in this project: the storage figure has been
 * wrong three separate ways, each time because something was counted from a
 * summary rather than from the records that occupy the space.
 */

const doc = (id: string, title: string): DocumentSummary => ({
  id,
  title,
  codePointCount: 100,
  languageCodes: ["en-US"],
  favorite: false,
  audioVersionCount: 1,
  latestVersion: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

const version = (
  over: Partial<AudioVersion> & { id: string },
): AudioVersion => ({
  documentId: "doc_a",
  snapshotId: "snap_1",
  snapshotHash: "0".repeat(64),
  capability: "FULL",
  compatibility: "CURRENT",
  voiceId: "Joanna",
  languageCode: "en-US",
  durationMs: 60_000,
  sizeBytes: 480_000,
  deleting: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

const job = (over: Partial<JobSummary> & { id: string }): JobSummary => ({
  documentId: "doc_a",
  documentTitle: "A",
  audioVersionId: null,
  status: "SUCCEEDED",
  stages: [],
  voiceId: "Joanna",
  reservedMicrodollars: 10_000,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:01:00.000Z",
  ...over,
});

describe("deriveStorageBreakdown", () => {
  it("sums bytes from the version records, not from a count", () => {
    // The figure was derived from a per-document table twice before, and both
    // times deleting one recording of two freed nothing on this page while the
    // document screen showed half the bytes gone.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "v1", sizeBytes: 1_000 }),
        version({ id: "v2", sizeBytes: 2_000 }),
      ],
    );
    expect(breakdown.documents[0].bytes).toBe(3_000);
    expect(breakdown.documents[0].versionCount).toBe(2);
    expect(breakdown.totalBytes).toBe(3_000);
  });

  it("orders documents by size, largest first", () => {
    // The question is what to delete, and the answer is almost always at the
    // top. A reader should not have to scan for it.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A"), doc("doc_b", "B")],
      [
        version({ id: "v1", documentId: "doc_a", sizeBytes: 1_000 }),
        version({ id: "v2", documentId: "doc_b", sizeBytes: 9_000 }),
      ],
    );
    expect(breakdown.documents.map((d) => d.documentId)).toEqual([
      "doc_b",
      "doc_a",
    ]);
  });

  it("breaks size ties by title so the order does not shuffle", () => {
    // A list that reorders between reloads is one you cannot work through.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_z", "Zebra"), doc("doc_a", "Apple")],
      [
        version({ id: "v1", documentId: "doc_z", sizeBytes: 5_000 }),
        version({ id: "v2", documentId: "doc_a", sizeBytes: 5_000 }),
      ],
    );
    expect(breakdown.documents.map((d) => d.title)).toEqual(["Apple", "Zebra"]);
  });

  it("separates the outdated bytes, which are what cleanup means", () => {
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "v1", sizeBytes: 1_000, compatibility: "CURRENT" }),
        version({ id: "v2", sizeBytes: 4_000, compatibility: "OUTDATED" }),
      ],
    );
    expect(breakdown.documents[0].bytes).toBe(5_000);
    expect(breakdown.documents[0].outdatedBytes).toBe(4_000);
    expect(breakdown.documents[0].outdatedVersionCount).toBe(1);
  });

  it("counts a version whose document is gone rather than hiding it", () => {
    // §4: "never pretend bytes do not exist". An orphan occupies space and
    // cannot be reached through the library, so this page is the only place it
    // can be seen.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "v1", documentId: "doc_a", sizeBytes: 1_000 }),
        version({ id: "v2", documentId: "doc_gone", sizeBytes: 7_000 }),
      ],
    );
    expect(breakdown.orphanedBytes).toBe(7_000);
    expect(breakdown.orphanedVersionIds).toEqual(["v2"]);
    // And it is still in the total, which is the whole point.
    expect(breakdown.totalBytes).toBe(8_000);
    expect(breakdown.documents).toHaveLength(1);
  });

  it("tracks bytes already being removed separately", () => {
    // §4 releases quota only once removal is confirmed, so these bytes still
    // exist and must not be offered as space to reclaim.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [version({ id: "v1", sizeBytes: 3_000, deleting: true })],
    );
    expect(breakdown.documents[0].deletingBytes).toBe(3_000);
    expect(breakdown.totalBytes).toBe(3_000);
  });

  it("handles no documents and no versions", () => {
    expect(deriveStorageBreakdown([], [])).toEqual({
      documents: [],
      orphanedBytes: 0,
      orphanedVersionIds: [],
      reclaimableOrphanBytes: 0,
      reclaimableOrphanIds: [],
      totalBytes: 0,
    });
  });
});

describe("reclaimableBytes", () => {
  it("counts the outdated recordings and the orphans", () => {
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "v1", sizeBytes: 1_000, compatibility: "CURRENT" }),
        version({ id: "v2", sizeBytes: 4_000, compatibility: "OUTDATED" }),
        version({ id: "v3", documentId: "doc_gone", sizeBytes: 500 }),
      ],
    );
    expect(reclaimableBytes(breakdown)).toBe(4_500);
  });

  it("never goes negative when a current recording is being removed", () => {
    // Computing this as `outdatedBytes - deletingBytes` was wrong: the two sets
    // overlap in only one direction, so deleting a *current* recording made the
    // page promise negative space.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({
          id: "v1",
          sizeBytes: 9_000,
          compatibility: "CURRENT",
          deleting: true,
        }),
      ],
    );
    expect(reclaimableBytes(breakdown)).toBe(0);
  });

  it("excludes an orphan already being removed", () => {
    // `orphanedBytes` counted every orphan regardless, so the "could be freed"
    // headline promised bytes that were leaving anyway and the Remove button
    // offered to delete them a second time — the same overlap the per-document
    // figures were already careful about.
    const breakdown = deriveStorageBreakdown(
      [],
      [
        version({ id: "gone1", documentId: "doc_gone", sizeBytes: 1_000 }),
        version({
          id: "gone2",
          documentId: "doc_gone",
          sizeBytes: 6_000,
          deleting: true,
        }),
      ],
    );
    // Both still occupy space — §4: never pretend bytes do not exist.
    expect(breakdown.orphanedBytes).toBe(7_000);
    // Only one can be offered.
    expect(breakdown.reclaimableOrphanIds).toEqual(["gone1"]);
    expect(reclaimableBytes(breakdown)).toBe(1_000);
  });

  it("excludes an outdated recording already being removed", () => {
    // Its bytes are on their way out regardless; offering them again would
    // promise the same space twice.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "v1", sizeBytes: 2_000, compatibility: "OUTDATED" }),
        version({
          id: "v2",
          sizeBytes: 5_000,
          compatibility: "OUTDATED",
          deleting: true,
        }),
      ],
    );
    expect(reclaimableBytes(breakdown)).toBe(2_000);
  });
});

describe("deriveLedger", () => {
  it("records a reservation for every job", () => {
    const entries = deriveLedger([job({ id: "job_1", status: "QUEUED" })]);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("reserved");
  });

  it("settles a success in full", () => {
    const entries = deriveLedger([job({ id: "job_1", status: "SUCCEEDED" })]);
    expect(entries.map((e) => e.kind)).toEqual(["consumed", "reserved"]);
  });

  it("bills a partial result in full, because both stages were submitted", () => {
    // A partial result is a partial *product*, not a partial bill. Halving it
    // here would make the page disagree with the money.
    const entries = deriveLedger([
      job({ id: "job_1", status: "PARTIAL", reservedMicrodollars: 8_000 }),
    ]);
    const consumed = entries.find((e) => e.kind === "consumed");
    expect(consumed?.microdollars).toBe(8_000);
  });

  it("gives back a failed reservation", () => {
    const entries = deriveLedger([job({ id: "job_1", status: "FAILED" })]);
    expect(entries.some((e) => e.kind === "released")).toBe(true);
  });

  it("leaves an unknown outcome reserved and says nothing more", () => {
    // The money is committed, nobody can say whether it was spent, and an entry
    // claiming either would be a guess written into an account.
    const entries = deriveLedger([
      job({ id: "job_1", status: "NEEDS_RECONCILIATION" }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("reserved");
  });

  it("puts the newest entry first, with a stable tiebreak", () => {
    // Two entries can share a timestamp — a job that succeeded inside a second
    // — and without a tiebreak they swap places between reloads.
    const entries = deriveLedger([
      job({
        id: "job_1",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
    ]);
    expect(entries.map((e) => e.id)).toEqual([
      "job_1:consumed",
      "job_1:reserved",
    ]);
  });

  it("truncates to the requested length", () => {
    const many = Array.from({ length: 30 }, (_unused, index) =>
      job({ id: `job_${index}`, status: "QUEUED" }),
    );
    expect(deriveLedger(many, 5)).toHaveLength(5);
  });
});

describe("outstandingFromLedger", () => {
  it("equals what is still reserved across a complete ledger", () => {
    // The check that keeps the page from disagreeing with its own headline:
    // one job in flight and one unresolved are both still committed; a success
    // and a failure are both settled.
    const jobs = [
      job({ id: "job_ok", status: "SUCCEEDED", reservedMicrodollars: 1_000 }),
      job({ id: "job_bad", status: "FAILED", reservedMicrodollars: 2_000 }),
      job({ id: "job_run", status: "PROCESSING", reservedMicrodollars: 4_000 }),
      job({
        id: "job_unknown",
        status: "NEEDS_RECONCILIATION",
        reservedMicrodollars: 8_000,
      }),
    ];
    expect(outstandingFromLedger(deriveLedger(jobs, 1_000))).toBe(12_000);
  });

  it("is zero once everything has settled", () => {
    expect(
      outstandingFromLedger(
        deriveLedger(
          [
            job({ id: "a", status: "SUCCEEDED" }),
            job({ id: "b", status: "CANCELLED" }),
          ],
          1_000,
        ),
      ),
    ).toBe(0);
  });
});

describe("reclaimableVersionIds", () => {
  it("names exactly the recordings the offer would remove", () => {
    // The page offers "free 4 MB" and the button has to delete that and nothing
    // else. Re-deriving the list in the UI is how the figure and the action come
    // to disagree.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "keep", sizeBytes: 1_000, compatibility: "CURRENT" }),
        version({ id: "old1", sizeBytes: 2_000, compatibility: "OUTDATED" }),
        version({ id: "old2", sizeBytes: 2_000, compatibility: "OUTDATED" }),
        version({
          id: "going",
          sizeBytes: 9_000,
          compatibility: "OUTDATED",
          deleting: true,
        }),
      ],
    );

    expect(breakdown.documents[0].reclaimableVersionIds).toEqual([
      "old1",
      "old2",
    ]);
    // And the figure beside it is the sum of exactly those.
    expect(breakdown.documents[0].reclaimableBytes).toBe(4_000);
  });

  it("says whether a recording would survive the cleanup", () => {
    // The confirmation promises "the current recording stays". For a document
    // whose only recording is outdated that is false — and it is a seeded state,
    // not a hypothetical: "Release notes — draft 3" has exactly one recording
    // and it is marked outdated. A destructive prompt that misstates what
    // survives is the one piece of copy that has to be exact.
    const withCurrent = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "keep", compatibility: "CURRENT" }),
        version({ id: "old", compatibility: "OUTDATED" }),
      ],
    );
    expect(withCurrent.documents[0].keepsARecording).toBe(true);

    const onlyOutdated = deriveStorageBreakdown(
      [doc("doc_b", "B")],
      [version({ id: "old", documentId: "doc_b", compatibility: "OUTDATED" })],
    );
    expect(onlyOutdated.documents[0].keepsARecording).toBe(false);
  });

  it("counts a recording being removed as still surviving", () => {
    // Its removal may yet fail — §4 releases the quota only once confirmed — so
    // promising it is gone would be the opposite error.
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [
        version({ id: "keep", compatibility: "CURRENT", deleting: true }),
        version({ id: "old", compatibility: "OUTDATED" }),
      ],
    );
    expect(breakdown.documents[0].keepsARecording).toBe(true);
  });

  it("is empty when there is nothing to reclaim", () => {
    const breakdown = deriveStorageBreakdown(
      [doc("doc_a", "A")],
      [version({ id: "v1", compatibility: "CURRENT" })],
    );
    expect(breakdown.documents[0].reclaimableVersionIds).toEqual([]);
  });
});

describe("the ledger and retries", () => {
  it("names the retries rather than dating them at acceptance", () => {
    // `reservedMicrodollars` is a running total that the retry endpoint grows.
    // One entry carrying that total and dated the original acceptance claimed
    // the whole sum was committed then and showed nothing for the retry — the
    // one event that added money.
    const retried = job({
      id: "job_1",
      status: "SUCCEEDED",
      reservedMicrodollars: 100_944,
      stages: [
        {
          type: "AUDIO",
          state: "SUCCEEDED",
          attempt: 1,
          diagnosticCode: null,
          startedAt: "2026-12-01T10:00:00.000Z",
          endedAt: "2026-12-01T10:00:30.000Z",
        },
        {
          type: "MARKS",
          state: "SUCCEEDED",
          attempt: 2,
          diagnosticCode: null,
          startedAt: "2026-12-01T10:01:00.000Z",
          endedAt: "2026-12-01T10:01:30.000Z",
        },
      ],
    });

    const reserved = deriveLedger([retried]).find((e) => e.kind === "reserved");
    expect(reserved?.microdollars).toBe(100_944);
    expect(reserved?.note).toMatch(/1 retry/);
    expect(reserved?.note).not.toMatch(
      /^Reserved when the generation was accepted/,
    );
  });

  it("says nothing about retries when there were none", () => {
    const reserved = deriveLedger([
      job({
        id: "job_1",
        stages: [
          {
            type: "AUDIO",
            state: "SUCCEEDED",
            attempt: 1,
            diagnosticCode: null,
            startedAt: null,
            endedAt: null,
          },
        ],
      }),
    ]).find((e) => e.kind === "reserved");
    expect(reserved?.note).toBe("Reserved when the generation was accepted.");
  });
});
