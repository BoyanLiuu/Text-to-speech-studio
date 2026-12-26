import { describe, expect, it } from "vitest";
import { COST, TEXT, reserveMicrodollars } from "../limits/index.ts";
import {
  ESTIMATE_STAGES,
  estimateGeneration,
  judgeEstimate,
  remainingGenerationsOfSize,
} from "./estimate.ts";

/**
 * The figure a person reads before spending money, so these check that it is
 * *derived* rather than invented — the two constants that have gone wrong in
 * this project so far were both invented numbers that nothing multiplied until
 * much later.
 */

describe("the reservation is derived, not hardcoded", () => {
  it("uses the same function the admission path reserves with", () => {
    // Two spellings of one formula drift, and the figure shown to the user
    // would then disagree with the amount actually taken from the budget.
    expect(estimateGeneration(1_234).reservedMicrodollars).toBe(
      reserveMicrodollars(1_234),
    );
  });

  it("is characters × rate × stages, from the shared constants", () => {
    // Pinned against the constants rather than a literal, so changing the rate
    // changes the expectation instead of silently disagreeing with it.
    const characters = 1_000;
    expect(estimateGeneration(characters).reservedMicrodollars).toBe(
      characters *
        COST.microdollarsPerBilledCharacterPerStage *
        ESTIMATE_STAGES,
    );
  });

  it("bills the text twice, once per stage", () => {
    // The most surprising thing about this cost model: audio and word timings
    // are separate provider calls over the same text. An estimate counting it
    // once would be half the real reservation, and the UI says so explicitly
    // for the same reason.
    const once = 1_000 * COST.microdollarsPerBilledCharacterPerStage;
    expect(estimateGeneration(1_000).reservedMicrodollars).toBe(once * 2);
    expect(ESTIMATE_STAGES).toBe(2);
  });

  it("stays an integer at every size", () => {
    // Microdollars are integers throughout the accounting (ARCHITECTURE §10).
    // A fractional reservation would be rejected by the schema, and rounding it
    // at display time would hide a real drift in the ledger.
    for (const size of [1, 7, 999, 100_000]) {
      expect(
        Number.isInteger(estimateGeneration(size).reservedMicrodollars),
      ).toBe(true);
    }
  });

  it("costs nothing for no text", () => {
    expect(estimateGeneration(0).reservedMicrodollars).toBe(0);
  });
});

describe("which provider path", () => {
  it("uses the synchronous path up to its ceiling and the async one beyond", () => {
    // The two behave differently enough that the UI says which — a long
    // document can be left to run, a short one cannot usefully be.
    expect(estimateGeneration(TEXT.providerSyncBilledCharacterLimit).path).toBe(
      "synchronous",
    );
    expect(
      estimateGeneration(TEXT.providerSyncBilledCharacterLimit + 1).path,
    ).toBe("asynchronous");
  });

  it("flags text beyond even the asynchronous ceiling", () => {
    // Not an affordability problem — no amount of allowance makes it
    // synthesizable in one piece, so the advice has to be "split it" rather
    // than "free up some budget".
    expect(
      estimateGeneration(TEXT.providerAsyncBilledCharacterLimit)
        .exceedsProviderLimit,
    ).toBe(false);
    expect(
      estimateGeneration(TEXT.providerAsyncBilledCharacterLimit + 1)
        .exceedsProviderLimit,
    ).toBe(true);
  });
});

describe("affordability", () => {
  it("is judged against what is available, not against the cap", () => {
    // `available` is `cap − consumed − reserved`. Judging against
    // `cap − consumed` would authorize work the server then refuses, because
    // money committed to a job in flight is not available to a second one.
    const estimate = estimateGeneration(1_000);
    const exactly = judgeEstimate(1_000, estimate.reservedMicrodollars);
    const oneShort = judgeEstimate(1_000, estimate.reservedMicrodollars - 1);

    expect(exactly.affordable).toBe(true);
    expect(oneShort.affordable).toBe(false);
  });

  it("reports the shortfall, not just a refusal", () => {
    // "Not enough" without a number gives no way to decide whether deleting one
    // recording would be enough or whether the month is simply over.
    const estimate = estimateGeneration(1_000);
    const verdict = judgeEstimate(1_000, estimate.reservedMicrodollars - 400);

    expect(verdict.affordable).toBe(false);
    if (verdict.affordable) return;
    expect(verdict.reason).toBe("QUOTA_EXCEEDED");
    expect(verdict.shortfallMicrodollars).toBe(400);
  });

  it("reports a provider limit ahead of a quota shortfall", () => {
    // With both wrong, the length is the one to say: no amount of allowance
    // fixes it, so advising "free up budget" would send the user to do
    // something that cannot help.
    const verdict = judgeEstimate(
      TEXT.providerAsyncBilledCharacterLimit + 1,
      0,
    );
    expect(verdict.affordable).toBe(false);
    if (verdict.affordable) return;
    expect(verdict.reason).toBe("PROVIDER_LIMIT");
  });

  it("allows an empty document through, since it reserves nothing", () => {
    // Emptiness is the editor's objection to raise, not the budget's. Reporting
    // a quota problem for an empty document would send the user to delete
    // recordings over nothing.
    expect(judgeEstimate(0, 0).affordable).toBe(true);
  });
});

describe("how many more", () => {
  it("answers the question a currency figure does not", () => {
    const estimate = estimateGeneration(1_000);
    const budget = estimate.reservedMicrodollars * 3;
    expect(remainingGenerationsOfSize(1_000, budget)).toBe(3);
  });

  it("rounds down, because a partial generation is not one", () => {
    const estimate = estimateGeneration(1_000);
    expect(
      remainingGenerationsOfSize(1_000, estimate.reservedMicrodollars * 2 - 1),
    ).toBe(1);
  });

  it("reports zero rather than a negative when the budget is spent", () => {
    expect(remainingGenerationsOfSize(1_000, 0)).toBe(0);
  });

  it("reports zero for an empty document, not Infinity", () => {
    // `estimateResponseSchema` types this as a non-negative integer, so
    // Infinity could not survive the response — and returning it meant every
    // caller had to remember a guard, including the real route at M05.
    expect(remainingGenerationsOfSize(0, 1_000_000)).toBe(0);
    expect(Number.isFinite(remainingGenerationsOfSize(0, 1_000_000))).toBe(
      true,
    );
  });
});

describe("the whole month's allowance", () => {
  it("covers roughly the documented new-input allowance", () => {
    // ARCHITECTURE §10 states a $4 cap and a 500 000-character allowance
    // "before retries". Those two numbers come from different parts of the
    // document and have to agree, or one of them is wrong — which is exactly
    // the failure the storage fixture had.
    const cap = COST.monthlySynthesisCapMicrodollars;
    const charactersAffordable = Math.floor(
      cap / (COST.microdollarsPerBilledCharacterPerStage * ESTIMATE_STAGES),
    );

    expect(charactersAffordable).toBe(COST.newInputCharacterAllowance);
  });
});
