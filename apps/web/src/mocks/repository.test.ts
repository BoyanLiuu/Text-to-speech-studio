import { afterEach, describe, expect, it } from "vitest";
import { MOCK_IDENTITIES } from "./identities";
import {
  listDocuments,
  listJobs,
  readUsage,
  listVersions,
  saveDocuments,
  saveJobs,
  saveVersions,
} from "./repository";
import { resetStore } from "./store";

const BOYAN = MOCK_IDENTITIES.boyan.userId;
const READER = MOCK_IDENTITIES.reader.userId;
const OUTSIDER = MOCK_IDENTITIES.outsider.userId;

afterEach(() => {
  resetStore();
  window.localStorage.clear();
});

describe("seeding", () => {
  it("seeds each owner with their own fixtures", () => {
    // Two identities exist so that ownership can be demonstrated rather than
    // asserted. If both seeded the same records, switching identity would show
    // identical data and prove nothing.
    const boyanIds = listDocuments(BOYAN).map((document) => document.id);
    const readerIds = listDocuments(READER).map((document) => document.id);

    expect(boyanIds.length).toBeGreaterThan(0);
    expect(readerIds.length).toBeGreaterThan(0);
    expect(boyanIds).not.toEqual(expect.arrayContaining(readerIds));
  });

  it("seeds the non-allowlisted identity with nothing", () => {
    expect(listDocuments(OUTSIDER)).toEqual([]);
    expect(listJobs(OUTSIDER)).toEqual([]);
  });

  it("does not re-seed after the owner deletes everything", () => {
    // The bug this catches is the one a naive "seed when empty" check creates:
    // delete every document, reload, and the fixtures come back — so deletion
    // appears not to work, and the reviewer cannot tell a persistence bug from
    // a re-seeding one. Hence the explicit `seeded` sentinel rather than an
    // emptiness test.
    expect(listDocuments(BOYAN).length).toBeGreaterThan(0);

    saveDocuments(BOYAN, []);

    expect(listDocuments(BOYAN)).toEqual([]);
  });
});

describe("usage", () => {
  it("leaves nothing unaccounted for below the cap", () => {
    // The bug: three figures on the dashboard that do not sum to the cap,
    // because `available` was computed as `cap - consumed` and forgot that
    // money reserved for a job in flight is already committed.
    //
    // Stated as `>=` rather than `==` deliberately. Reservations CAN exceed the
    // cap — only `available` is floored at zero, because the schema forbids a
    // negative — so an over-reserved month sums to more than the cap and that
    // is correct. A flat equality assertion passes today only because the
    // fixtures sit under the cap, and would start failing at M02 for a reason
    // that is not a defect.
    const usage = readUsage(BOYAN);
    const { capMicrodollars, consumedMicrodollars, reservedMicrodollars } =
      usage.synthesis;
    const committed = consumedMicrodollars + reservedMicrodollars;

    expect(
      usage.synthesis.availableMicrodollars + committed,
    ).toBeGreaterThanOrEqual(capMicrodollars);

    // Under the cap, the three must agree exactly — nothing may go missing.
    if (committed <= capMicrodollars) {
      expect(usage.synthesis.availableMicrodollars).toBe(
        capMicrodollars - committed,
      );
    }
  });

  it("never reports a negative balance when reservations exceed the cap", () => {
    // `usageSummarySchema` forbids a negative `available`, so an over-reserved
    // month must clamp rather than produce a number the contract rejects — and
    // `readUsage` parses through that schema on the way out of the handler, so
    // the failure would surface as a contract error rather than a bad figure.
    const overCap = [
      {
        ...listJobs(BOYAN)[0],
        id: "job_over_cap",
        status: "PROCESSING" as const,
        reservedMicrodollars: 99_000_000,
      },
    ];
    saveJobs(BOYAN, overCap);

    const usage = readUsage(BOYAN);
    expect(usage.synthesis.availableMicrodollars).toBe(0);
    expect(usage.synthesis.reservedMicrodollars).toBeGreaterThan(
      usage.synthesis.capMicrodollars,
    );
  });

  it("counts a job whose outcome is unknown as reserved, not spent", () => {
    // An unresolved provider call still has money committed against it. Treating
    // it as spent would under-report the exposure; treating it as free would let
    // admission authorize work the budget cannot cover.
    const usage = readUsage(BOYAN);
    const uncertain = listJobs(BOYAN).filter(
      (job) => job.status === "NEEDS_RECONCILIATION",
    );

    expect(uncertain.length).toBeGreaterThan(0);
    const exposure = uncertain.reduce(
      (total, job) => total + job.reservedMicrodollars,
      0,
    );
    expect(usage.synthesis.reservedMicrodollars).toBeGreaterThanOrEqual(
      exposure,
    );
  });

  it("seeds a library that fits inside the storage quota", () => {
    // The bug: the seeded library occupied 257 % of the 1 GiB quota, because
    // the bytes-per-second fixture implied 384 kbps for mono speech. The home
    // meter opened reading "2.5 GB of 1.0 GB" — the numbers-that-disagree
    // failure the usage derivation exists to avoid — and every generation would
    // have failed admission once STORAGE_EXCEEDED is enforced.
    //
    // Asserted rather than spot-checked so that adding fixtures cannot quietly
    // push it back over.
    const usage = readUsage(BOYAN);
    expect(usage.storage.usedBytes).toBeLessThan(usage.storage.quotaBytes);
    // And comfortably so, with room for the documents a reviewer creates.
    expect(usage.storage.usedBytes).toBeLessThan(
      usage.storage.quotaBytes * 0.6,
    );
  });

  it("follows the stored records rather than the fixtures", () => {
    // The bug: usage derived from the fixture module, so the storage figure
    // stayed frozen while the library emptied. A mock backend exists to expose
    // this class of incoherence, not to hide it.
    const before = readUsage(BOYAN).storage.usedBytes;
    expect(before).toBeGreaterThan(0);

    // Both collections, because that is what deleting a document does — the
    // handler removes the recordings first and the document after.
    saveVersions(BOYAN, []);
    saveDocuments(BOYAN, []);

    expect(readUsage(BOYAN).storage.usedBytes).toBe(0);
  });

  it("still counts a recording whose document is gone", () => {
    // FEATURE_ARCHITECTURE §4: never pretend bytes do not exist. An orphaned
    // version record means the audio is still occupying space, so it must keep
    // counting against the quota — the alternative is a storage figure that
    // under-reports exactly when something went wrong.
    const versions = listVersions(BOYAN);
    expect(versions.length).toBeGreaterThan(0);

    saveDocuments(BOYAN, []);

    expect(readUsage(BOYAN).storage.usedBytes).toBeGreaterThan(0);
  });
});
