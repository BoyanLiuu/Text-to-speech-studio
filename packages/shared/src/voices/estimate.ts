import type { EstimateResponse } from "../contracts/index.ts";
import { TEXT, reserveMicrodollars } from "../limits/index.ts";

/**
 * What a generation would cost, and whether it is affordable.
 *
 * This is the number a person looks at before spending money, so the care is in
 * what it does **not** do: it invents nothing. The rate comes from
 * `COST.microdollarsPerBilledCharacterPerStage`, the allowance from the usage
 * endpoint, and the character count from the canonical text. Three inputs, all
 * owned elsewhere.
 *
 * Every figure here is a *reservation*, not a prediction of the invoice.
 * FEATURE_ARCHITECTURE.md §4 reserves the worst authorized case and reconciles
 * the real charge afterwards, so this deliberately over-states rather than
 * guesses — a user told £0.02 and charged £0.03 has been misled, and one told
 * £0.03 and charged £0.02 has not.
 */

export const ESTIMATE_STAGES = 2 as const;

export type GenerationEstimate = {
  /** Characters the provider will bill for. See the note on `billedCharacters`. */
  billedCharacters: number;
  /** Worst-case reservation, in integer microdollars, for both stages. */
  reservedMicrodollars: number;
  /** Which synthesis path the length selects. */
  path: "synchronous" | "asynchronous";
  /** Over the provider's own ceiling for the asynchronous path. */
  exceedsProviderLimit: boolean;
};

export type EstimateVerdict =
  | { affordable: true; estimate: GenerationEstimate }
  | {
      affordable: false;
      estimate: GenerationEstimate;
      reason: "QUOTA_EXCEEDED" | "PROVIDER_LIMIT";
      /** How much more would be needed, for the quota case. */
      shortfallMicrodollars: number;
    };

/**
 * Billed characters for a piece of canonical text.
 *
 * **Code points, and flagged as unverified.** Polly bills per character, and
 * what it counts as a character for a multi-byte script is not something this
 * project has confirmed — it could be code points, UTF-8 bytes, or UTF-16
 * units, and for Japanese those differ by a factor of three. FEATURE_ARCHITECTURE
 * §2 says "provider billing counts reconciled conservatively", which is the
 * instruction being followed here: count code points now, reconcile against the
 * real charge at M10, and never let the displayed figure be the smaller of the
 * candidates.
 */
export const billedCharacters = (codePointCount: number): number =>
  codePointCount;

/**
 * Both stages, at the planning rate. Audio and marks are separate provider
 * calls over the same text, so the text is billed twice — the single most
 * surprising thing about this product's cost model, and the reason the rate
 * constant is named "per stage".
 */
export const estimateGeneration = (
  codePointCount: number,
): GenerationEstimate => {
  const billed = billedCharacters(codePointCount);

  return {
    billedCharacters: billed,
    // `reserveMicrodollars` from `../limits`, not a second copy of the
    // arithmetic. That function is what admission actually reserves with, and
    // two spellings of the same formula in one repository drift — at which
    // point the figure shown to the user disagrees with the amount taken.
    reservedMicrodollars: reserveMicrodollars(billed),
    // The provider's synchronous path has a much lower ceiling, and the two
    // behave differently enough that the UI says which one a document will take.
    path:
      billed <= TEXT.providerSyncBilledCharacterLimit
        ? "synchronous"
        : "asynchronous",
    exceedsProviderLimit: billed > TEXT.providerAsyncBilledCharacterLimit,
  };
};

/**
 * Whether this generation can proceed against the remaining allowance.
 *
 * Compared against `available`, which the usage endpoint computes as
 * `cap − consumed − reserved`. Comparing against `cap − consumed` instead would
 * authorize work the server then refuses, because money already committed to a
 * job in flight is not available to a second one.
 */
export const judgeEstimate = (
  codePointCount: number,
  availableMicrodollars: number,
): EstimateVerdict => {
  const estimate = estimateGeneration(codePointCount);

  if (estimate.exceedsProviderLimit) {
    return {
      affordable: false,
      estimate,
      reason: "PROVIDER_LIMIT",
      shortfallMicrodollars: 0,
    };
  }

  if (estimate.reservedMicrodollars > availableMicrodollars) {
    return {
      affordable: false,
      estimate,
      reason: "QUOTA_EXCEEDED",
      shortfallMicrodollars:
        estimate.reservedMicrodollars - availableMicrodollars,
    };
  }

  return { affordable: true, estimate };
};

/**
 * How many more documents of this size the allowance covers, including this
 * one. Answers the question people actually have — "can I keep doing this" —
 * which a currency figure alone does not.
 */
export const remainingGenerationsOfSize = (
  codePointCount: number,
  availableMicrodollars: number,
): number => {
  const { reservedMicrodollars } = estimateGeneration(codePointCount);
  // Zero, not Infinity. An empty document reserves nothing, so the honest
  // answer to "how many more of these" is that there is nothing to count — and
  // `estimateResponseSchema` types this field as a non-negative integer, so
  // Infinity could not survive the response anyway. Returning it meant every
  // caller had to remember a guard; the real route at M05 would have had to
  // remember it too.
  if (reservedMicrodollars <= 0) return 0;
  return Math.floor(availableMicrodollars / reservedMicrodollars);
};

/**
 * How long a recording of this many billed characters is likely to run.
 *
 * **A stand-in with no authority.** Real durations come from the provider, which
 * is why `AudioVersion.durationMs` is nullable at all. It exists so a job can
 * record what its finished recording will claim — fixed at creation, because by
 * the time it succeeds the document's text may have been edited.
 *
 * Here rather than beside the mock, where it started, because both
 * implementations need the same number: the mock's simulator fabricates a
 * version from it, and real admission stores it on the job. Two constants would
 * be two answers to "how long is this", and the usage page adds storage up from
 * exactly that figure.
 */
const BILLED_CHARACTERS_PER_SECOND = 15;

export const estimateDurationMs = (billedCharacters: number): number =>
  Math.round((billedCharacters / BILLED_CHARACTERS_PER_SECOND) * 1000);

/**
 * The whole estimate response, assembled once.
 *
 * `judgeEstimate` answers the question; this shapes the answer. Both
 * implementations of `POST /generations/estimate` return exactly these eight
 * fields, and the mapping — which `reason` is null, when `shortfall` is zero —
 * had been written out beside the mock handler, about to be copied into a route.
 * The fourth decision this milestone has moved here for that reason, after the
 * query parser, the error-status maps and the draft admission.
 *
 * `remainingGenerationsOfSize` needs no empty-document guard: it answers 0
 * rather than Infinity for text of no length.
 */
export const describeEstimate = (
  codePointCount: number,
  availableMicrodollars: number,
): EstimateResponse => {
  const verdict = judgeEstimate(codePointCount, availableMicrodollars);

  return {
    billedCharacters: verdict.estimate.billedCharacters,
    reservedMicrodollars: verdict.estimate.reservedMicrodollars,
    path: verdict.estimate.path,
    affordable: verdict.affordable,
    reason: verdict.affordable ? null : verdict.reason,
    shortfallMicrodollars: verdict.affordable
      ? 0
      : verdict.shortfallMicrodollars,
    availableMicrodollars,
    remainingGenerationsOfThisSize: remainingGenerationsOfSize(
      codePointCount,
      availableMicrodollars,
    ),
  };
};
