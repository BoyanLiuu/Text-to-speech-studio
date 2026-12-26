import { COST, RATE } from "@readalong/shared/limits";
import { admitDraft } from "@readalong/shared/text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/database/index.ts";
import { readUsageSummary, reportBudget } from "../src/repositories/budget.ts";
import {
  admitGeneration,
  type AdmissionInput,
} from "../src/repositories/admission.ts";
import { createDocument } from "../src/repositories/writes.ts";

/**
 * The allowance is one pot, and until M06 every account had its own.
 *
 * `COST.monthlySynthesisCapMicrodollars` is four dollars of real Polly billing
 * and ARCHITECTURE.md §10 calls it the *authoritative global* cap;
 * `RATE.concurrentJobsGlobal` is three. Both were enforced per owner or not at
 * all — the second was defined in `packages/shared` and read by nothing — so N
 * allowlisted accounts could commit N × $4 and hold 2N provider calls open.
 *
 * Every case here needs **two accounts**, which is why none of the 44 existing
 * checks caught it: each of them uses one owner, and against one owner a
 * per-account cap and a shared cap are the same number. That is also why the
 * owner's row lock is not the mechanism — two owners lock two different rows —
 * and why `withGlobalQuotaLock` exists.
 *
 * Fewer concurrent calls than `DATABASE_POOL_MAX` (5), for the reason
 * `admission.check.ts` gives: a transaction holds a connection for its whole
 * life, so firing more would queue on the pool instead of on the lock and the
 * test would measure the wrong thing.
 *
 * ### Sized against what is left, not against the cap
 *
 * These reserve almost everything, and "everything" is now shared with whatever
 * else is in this database — including a recording made by hand in the browser,
 * which is how this first failed. Reading the remaining allowance at the start
 * of each case is not defensive tidiness: the pot being shared is the property
 * under test, so a test that assumes it owns all of it is asserting against the
 * thing it exists to prove.
 */

/** What the shared pot has left right now, before this case commits anything. */
const available = async (): Promise<number> => (await reportBudget()).available;

const OWNERS = [
  "user_mock_shared_a",
  "user_mock_shared_b",
  "user_mock_shared_c",
] as const;

type Account = { ownerId: string; input: AdmissionInput };

const makeAccount = async (
  mockIdentity: string,
  reservedMicrodollars: number,
): Promise<Account> => {
  const owner = await prisma.user.upsert({
    where: { mockIdentity },
    update: { allowlisted: true },
    create: { mockIdentity, allowlisted: true },
  });

  const admitted = await admitDraft(
    `Shared ${mockIdentity}`,
    `Text belonging to ${mockIdentity}, synthesized on its own account.`,
  );
  if (!admitted.ok) throw new Error("fixture draft refused");
  const document = await createDocument({
    ownerId: owner.id,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });

  return {
    ownerId: owner.id,
    input: {
      ownerId: owner.id,
      documentId: document.id,
      voiceId: "Joanna",
      languageCode: "en-US",
      canonicalText: admitted.canonicalText,
      snapshotHash: admitted.hash,
      normalizationVersion: admitted.normalizationVersion,
      codePointCount: admitted.codePointCount,
      utf8ByteCount: admitted.utf8ByteCount,
      reservedMicrodollars,
      estimatedDurationMs: 30_000,
      idempotencyKey: null,
      requestFingerprint: `${document.id}:Joanna`,
    },
  };
};

/**
 * A second generation for an account that already has one.
 *
 * Different text, so it is a different snapshot and escapes the
 * duplicate-in-flight guard — which is matched on document, voice and snapshot
 * and would otherwise refuse this before any limit was consulted.
 */
const second = async (account: Account): Promise<AdmissionInput> => {
  const admitted = await admitDraft(
    "Shared second",
    `A different text for ${account.ownerId}, so the snapshot differs.`,
  );
  if (!admitted.ok) throw new Error("fixture draft refused");
  const document = await createDocument({
    ownerId: account.ownerId,
    title: admitted.title,
    canonicalText: admitted.canonicalText,
    hash: admitted.hash,
    codePointCount: admitted.codePointCount,
  });
  return {
    ...account.input,
    documentId: document.id,
    canonicalText: admitted.canonicalText,
    snapshotHash: admitted.hash,
    codePointCount: admitted.codePointCount,
    utf8ByteCount: admitted.utf8ByteCount,
    requestFingerprint: `${document.id}:Joanna`,
  };
};

const clear = async () => {
  await prisma.user.deleteMany({
    where: { mockIdentity: { in: [...OWNERS] } },
  });
};

beforeEach(clear);

afterAll(async () => {
  await clear();
  await prisma.$disconnect();
});

describe("the synthesis cap is one pot", () => {
  it("refuses an account whose own spending is nil but the pot is empty", async () => {
    // Account A takes almost all four dollars in one job.
    // All but a sliver of what remains, so account B below has nothing to draw
    // on whatever else this database already holds.
    const a = await makeAccount(OWNERS[0], (await available()) - 1_000);
    const admitted = await admitGeneration(a.input);
    expect(admitted.ok).toBe(true);

    // Account B has spent nothing at all, and there is nothing left to spend.
    // Before this slice B was admitted and the month committed roughly $8.
    const b = await makeAccount(OWNERS[1], 4_000);
    const refused = await admitGeneration(b.input);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("QUOTA_EXCEEDED");
  });

  it("still admits a second account while the pot has room", async () => {
    // The complement, so the test above is not passing because two accounts
    // can never both generate.
    const a = await makeAccount(OWNERS[0], 4_000);
    expect((await admitGeneration(a.input)).ok).toBe(true);

    const b = await makeAccount(OWNERS[1], 4_000);
    expect((await admitGeneration(b.input)).ok).toBe(true);
  });

  it("holds the cap when two accounts ask at the same instant", async () => {
    // Each asks for a little over half the pot, simultaneously. The per-owner
    // row lock cannot order these — they are different rows — so without the
    // global lock both read "enough left" and both reserve.
    const half = Math.floor((await available()) / 2) + 1_000;
    const a = await makeAccount(OWNERS[0], half);
    const b = await makeAccount(OWNERS[1], half);

    const outcomes = await Promise.all([
      admitGeneration(a.input),
      admitGeneration(b.input),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);

    // And the pot was never overcommitted, which is the property that matters
    // rather than which of the two won.
    const jobs = await prisma.generationJob.findMany({
      where: { owner: { mockIdentity: { in: [...OWNERS] } } },
      select: { reservedMicrodollars: true },
    });
    const committed = jobs.reduce(
      (total, job) => total + job.reservedMicrodollars,
      0,
    );
    expect(committed).toBeLessThanOrEqual(COST.monthlySynthesisCapMicrodollars);
  });
});

describe("the at-once limit is shared too", () => {
  it("refuses a third account's first job when three are already running", async () => {
    // Two for A, which is `concurrentJobsPerUser`, and one for B: three
    // running, which is `concurrentJobsGlobal`.
    expect(RATE.concurrentJobsPerUser).toBe(2);
    expect(RATE.concurrentJobsGlobal).toBe(3);

    const a = await makeAccount(OWNERS[0], 4_000);
    expect((await admitGeneration(a.input)).ok).toBe(true);
    expect((await admitGeneration(await second(a))).ok).toBe(true);

    const b = await makeAccount(OWNERS[1], 4_000);
    expect((await admitGeneration(b.input)).ok).toBe(true);

    // C has never generated anything and is under its own at-once limit. The
    // shared one is what refuses it; before this slice nothing did, and four
    // provider calls would have been outstanding against a limit of three.
    const c = await makeAccount(OWNERS[2], 4_000);
    const refused = await admitGeneration(c.input);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("CONCURRENCY_EXCEEDED");
    expect(refused.message).toContain("every account");
  });
});

/**
 * The reporting half, which the admission cases above do not cover.
 *
 * Enforcement and display have to agree or the page contradicts a refusal, and
 * that agreement is a separate claim with its own way of being wrong: the figures
 * could be enforced globally and still reported per owner, which is precisely
 * what they did before this slice. One account's summary reflecting another
 * account's spending is the only observable difference.
 */
describe("the usage summary reports the shared pot", () => {
  it("shows an account spending it has not done itself", async () => {
    const a = await makeAccount(OWNERS[0], 400_000);
    expect((await admitGeneration(a.input)).ok).toBe(true);

    // B has generated nothing. Its own figures are nil and the pot's are not.
    const b = await makeAccount(OWNERS[1], 4_000);
    const summary = await readUsageSummary(b.ownerId);

    // A's own figure, not one derived from the cap. An earlier version asserted
    // `cap - 400_000` on both lines and was wrong by exactly whatever this
    // database had already consumed — one recording made by hand in the browser
    // was enough to break it. Nothing here owns the whole pot, which is the
    // claim under test.
    expect(summary.synthesis.reservedMicrodollars).toBeGreaterThanOrEqual(
      a.input.reservedMicrodollars,
    );
    expect(summary.synthesis.availableMicrodollars).toBeLessThanOrEqual(
      COST.monthlySynthesisCapMicrodollars - a.input.reservedMicrodollars,
    );

    // `jobsToday` is the documented exception and stays this account's own, so
    // B is not told it has started a generation it has not started.
    expect(summary.jobsToday.used).toBe(0);
  });
});
