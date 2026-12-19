"use client";

import {
  estimateRequestSchema,
  estimateResponseSchema,
  type EstimateResponse,
  type VoiceCatalog,
} from "@readalong/shared/contracts";
import { POLLING, formatMicrodollars } from "@readalong/shared/limits";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info, Play, Volume2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "cn";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiPost } from "@/lib/api-client";
import { preferenceKey } from "@/mocks/keys";
import { voiceCatalogQuery } from "./catalog-query";

/**
 * Choosing a voice, and seeing what the generation would cost.
 *
 * The two belong together rather than in sequence (D018 puts configuration
 * beside the text, not after it): the cost depends on the text's length, so it
 * has to be visible while the text is still being edited. A wizard would show
 * the number after the point at which it could change anything.
 *
 * Covers the three voice-selector states `USER_FLOWS.md` §8 requires: catalog
 * loading/error, filter with no results, and preview unavailable.
 */

/**
 * A cheap 32-bit hash, for use as a cache key only.
 *
 * Not `hashCanonicalText`: that is SHA-256 and asynchronous, and nothing here
 * needs cryptographic strength — a collision costs one stale estimate that the
 * next keystroke corrects, not a wrong charge.
 */
const hashText = (value: string): number => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return hash;
};

const LAST_VOICE_KEY = preferenceKey("last-voice");

/** D004 asks for the choice to be remembered. A device preference, not an account one. */
const readLastVoice = (): string | null => {
  try {
    return window.localStorage.getItem(LAST_VOICE_KEY);
  } catch {
    return null;
  }
};

const writeLastVoice = (voiceId: string): void => {
  try {
    window.localStorage.setItem(LAST_VOICE_KEY, voiceId);
  } catch {
    /* private browsing; the choice simply will not persist */
  }
};

export const VoicePanel = ({
  text,
  language,
  voiceId,
  onVoiceChange,
  onLanguageChange,
  onEstimateChange,
}: {
  /** Raw editor text. Counted on the server, not here. */
  text: string;
  /** Selected language filter, or undefined for the whole catalog. */
  language: string | undefined;
  voiceId: string | null;
  onVoiceChange: (voiceId: string) => void;
  onLanguageChange: (language: string | undefined) => void;
  /**
   * The current estimate, reported upward so the editor can price its Generate
   * button.
   *
   * The query stays here — it is keyed on the debounced text and the chosen
   * voice, both of which this component owns. Lifting the query would move that
   * keying into a component with no reason to know about it; lifting only the
   * answer costs one callback.
   */
  onEstimateChange?: (estimate: EstimateResponse | null) => void;
}) => {
  const catalog = useQuery<VoiceCatalog>({
    ...voiceCatalogQuery(language),
    // Keeps the previous catalog mounted while a new language loads. Without
    // it, changing the filter put the query back into `isPending`, which
    // unmounted the very `<select>` the user was operating — losing focus on
    // every first switch, and in browsers where arrow keys fire `change` per
    // option, vanishing mid-keyboard-selection.
    placeholderData: (previous) => previous,
  });

  /**
   * The voice actually in play, which is not always `voiceId`.
   *
   * Two ways they diverge, and both used to leave the panel pricing a voice the
   * user could not see was selected:
   *
   *  - A remembered id that is no longer in the catalog — retired at M10, or
   *    written by an earlier build. No radio rendered as checked, yet the panel
   *    reported a voice was chosen and every estimate request answered 422.
   *  - A language filter that excludes the current choice. Pick Mizuki, filter
   *    to English, and the cost shown was still Mizuki's.
   *
   * Derived rather than corrected by an effect: a child cannot set a parent's
   * state during render, and doing it in an effect both re-renders and trips
   * `react-hooks/set-state-in-effect`. Treating it as "no voice" is also the
   * honest reading — a selection you cannot see is not a selection.
   */
  const availableIds = useMemo(
    () => new Set((catalog.data?.voices ?? []).map((voice) => voice.id)),
    [catalog.data],
  );
  const voiceIsAvailable =
    voiceId !== null &&
    (catalog.data === undefined || availableIds.has(voiceId));
  const effectiveVoiceId = voiceIsAvailable ? voiceId : null;

  /**
   * Debounced, not deferred.
   *
   * `useDeferredValue` is **not** a debounce — it re-renders with the new value
   * as soon as React is free, so the earlier version fired a POST per keystroke
   * and the comment claiming otherwise was simply wrong. This waits for the
   * typing to stop, using the same interval the library search uses.
   */
  const [debouncedText, setDebouncedText] = useState(text);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedText(text),
      POLLING.searchDebounceMs,
    );
    return () => window.clearTimeout(timer);
  }, [text]);

  const estimate = useQuery<EstimateResponse>({
    // Keyed by a cheap hash and a length, never the text itself. With the whole
    // document in the key, every distinct draft was retained as its own cache
    // entry for the default five-minute `gcTime` — typing 500 characters into a
    // 100 000-character document held roughly 500 full-length strings in memory.
    queryKey: [
      "estimate",
      effectiveVoiceId,
      debouncedText.length,
      hashText(debouncedText),
    ],
    queryFn: ({ signal }) =>
      apiPost(
        "/api/v1/generations/estimate",
        estimateRequestSchema.parse({
          text: debouncedText,
          voiceId: effectiveVoiceId,
        }),
        estimateResponseSchema,
        { signal },
      ),
    enabled: effectiveVoiceId !== null && debouncedText.trim().length > 0,
  });

  // Reported after render rather than during it, and only when the value
  // actually changes — calling a parent's setter mid-render is what turns a
  // shared estimate into a render loop.
  const reported = estimate.data ?? null;
  useEffect(() => {
    onEstimateChange?.(reported);
  }, [onEstimateChange, reported]);

  /**
   * Choose the first voice when nobody has chosen one.
   *
   * Without this, a first-time reader has no voice selected, which means no
   * estimate, which means the editor's Generate button cannot state a price —
   * and pressing it saved the document without generating anything, silently.
   * "Pick a voice" is also a decision most people have no opinion about on a
   * first visit; offering a sensible one and letting it be changed is better
   * than requiring an answer.
   */
  const firstAvailable = catalog.data?.voices[0]?.id ?? null;
  useEffect(() => {
    if (voiceId === null && firstAvailable !== null)
      onVoiceChange(firstAvailable);
  }, [firstAvailable, onVoiceChange, voiceId]);

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle className="text-base">Voice</CardTitle>
        <CardDescription>
          One voice per recording. Reading speed is chosen later, in the reader,
          and costs nothing extra.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {catalog.isError ? (
          <Alert variant="destructive">
            <AlertTriangle aria-hidden />
            <AlertTitle>The voice catalog could not be loaded</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>
                Your text is safe. Generation needs a voice, so it is blocked
                until this loads.
              </p>
              <Button size="sm" onClick={() => void catalog.refetch()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : catalog.isPending ? (
          <div className="space-y-2" aria-busy>
            <Skeleton className="h-9" />
            <Skeleton className="h-32" />
            <span className="sr-only">Loading voices</span>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="voice-language">Language</Label>
              <select
                id="voice-language"
                value={language ?? ""}
                onChange={(event) =>
                  onLanguageChange(
                    event.target.value === "" ? undefined : event.target.value,
                  )
                }
                className="border-input bg-background h-9 w-full cursor-pointer rounded-md border px-3 text-sm"
              >
                <option value="">All languages</option>
                {catalog.data.languages.map((entry) => (
                  <option key={entry.code} value={entry.code}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </div>

            {catalog.data.voices.length === 0 ? (
              // "Filter no results" (USER_FLOWS §8).
              //
              // Not reachable through the UI today: the select offers only
              // languages the catalog covers, and nothing else sets the filter.
              // Kept because it becomes reachable the moment a document's own
              // language seeds it — a document can be in a language Polly
              // Standard does not offer at all — and because the alternative is
              // rendering an empty list with no explanation.
              <div className="rounded-md border border-dashed px-4 py-6 text-center">
                <p className="text-sm font-medium">
                  No voices for this language
                </p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Nothing in the catalog reads it. Pick another language, or
                  choose a voice from the full list.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => onLanguageChange(undefined)}
                >
                  Show all voices
                </Button>
              </div>
            ) : (
              <fieldset className="space-y-1.5">
                <legend className="sr-only">Voice</legend>
                <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
                  {catalog.data.voices.map((voice) => {
                    const selected = voice.id === voiceId;
                    return (
                      <div
                        key={voice.id}
                        className={cn(
                          "flex items-center gap-2 rounded-md border px-2.5 py-2",
                          selected
                            ? "border-primary bg-accent"
                            : "border-transparent",
                        )}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <input
                            type="radio"
                            name="voice"
                            value={voice.id}
                            checked={selected}
                            onChange={() => {
                              onVoiceChange(voice.id);
                              writeLastVoice(voice.id);
                            }}
                            className="accent-primary"
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-sm">
                              {voice.name}
                            </span>
                            <span className="text-muted-foreground block truncate text-xs">
                              {voice.languageName} · {voice.gender}
                            </span>
                          </span>
                        </label>

                        {/*
                          "Preview unavailable". D004 asks for *static*
                          previews — pre-recorded samples — and none exist yet,
                          because Gate 1 forbids calling Polly. A locally
                          generated stand-in would misrepresent the voice being
                          chosen, which is the same error as attaching
                          mismatched speech marks: the choice would be made on
                          differences the real provider does not have.
                        */}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 shrink-0"
                          disabled={voice.previewUrl === null}
                          aria-label={
                            voice.previewUrl === null
                              ? `No sample of ${voice.name} yet`
                              : `Play a sample of ${voice.name}`
                          }
                          title={
                            voice.previewUrl === null
                              ? "Samples arrive once real synthesis is enabled"
                              : undefined
                          }
                        >
                          {voice.previewUrl === null ? (
                            <Volume2 aria-hidden />
                          ) : (
                            <Play aria-hidden />
                          )}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            )}

            {catalog.data.needsProviderVerification ? (
              <p className="text-muted-foreground text-xs">
                This catalog is transcribed from the provider&rsquo;s
                documentation and has not been checked against the account.
                Samples and verification arrive together with real synthesis.
              </p>
            ) : null}
          </>
        )}

        <EstimatePanel
          estimate={estimate.data}
          isPending={estimate.isPending && estimate.fetchStatus !== "idle"}
          error={estimate.error}
          onRetry={() => void estimate.refetch()}
          hasVoice={effectiveVoiceId !== null}
          hasText={text.trim().length > 0}
          rememberedVoiceMissing={voiceId !== null && !voiceIsAvailable}
        />
      </CardContent>
    </Card>
  );
};

const EstimatePanel = ({
  estimate,
  isPending,
  error,
  onRetry,
  hasVoice,
  hasText,
  rememberedVoiceMissing,
}: {
  estimate: EstimateResponse | undefined;
  isPending: boolean;
  error: Error | null;
  onRetry: () => void;
  hasVoice: boolean;
  hasText: boolean;
  /** A remembered voice that is not in the current catalog or filter. */
  rememberedVoiceMissing: boolean;
}) => {
  if (!hasText || !hasVoice) {
    return (
      <p className="text-muted-foreground border-t pt-3 text-xs">
        {rememberedVoiceMissing
          ? "The voice you used last is not in this list. Choose one to see what a recording would cost."
          : !hasText
            ? "Add some text to see what a recording would cost."
            : "Choose a voice to see what a recording would cost."}
      </p>
    );
  }

  // Checked before the pending branch. On failure `isPending` is false and the
  // data is undefined, so the old order rendered a skeleton that never
  // resolved — a cost panel spinning forever with no message and no retry,
  // while the catalog above it had both.
  if (error !== null) {
    return (
      <Alert variant="destructive" className="mt-3">
        <AlertTriangle aria-hidden />
        <AlertTitle>The cost could not be estimated</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>
            Your text is safe. Generation is blocked until the cost is known,
            because this is the figure the allowance is checked against.
          </p>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (isPending || estimate === undefined) {
    return <Skeleton className="mt-3 h-16" />;
  }

  return (
    <div className="space-y-2 border-t pt-3 text-xs">
      <dl className="space-y-1">
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Billed characters</dt>
          <dd className="tabular-nums">
            {estimate.billedCharacters.toLocaleString()} × 2 stages
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Reserved</dt>
          <dd className="font-medium tabular-nums">
            {formatMicrodollars(estimate.reservedMicrodollars)}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Left this month</dt>
          <dd className="tabular-nums">
            {formatMicrodollars(estimate.availableMicrodollars)}
          </dd>
        </div>
      </dl>

      {/*
        Two stages is the single most surprising thing about the cost model —
        the audio and the word timings are separate provider calls over the same
        text, so the text is paid for twice. Stated here rather than left to be
        inferred from a figure that looks twice as large as expected.
      */}
      <p className="text-muted-foreground">
        Audio and word timings are billed separately, so the text counts twice.
        This is a reservation of the worst case, not a quote — the real charge
        is reconciled afterwards.
      </p>

      {estimate.affordable ? (
        <p className="text-muted-foreground">
          Enough left for about {estimate.remainingGenerationsOfThisSize} more
          of this size.
        </p>
      ) : (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>
            {estimate.reason === "PROVIDER_LIMIT"
              ? "Too long for one recording"
              : "Not enough allowance left"}
          </AlertTitle>
          <AlertDescription>
            {estimate.reason === "PROVIDER_LIMIT"
              ? "The provider will not synthesize a document this long in one piece. Split it into sections."
              : `This needs ${formatMicrodollars(estimate.shortfallMicrodollars)} more than is left this month. Delete a recording to free some, or wait for the month to turn over.`}
          </AlertDescription>
        </Alert>
      )}

      {/*
        Only when the generation can actually happen. Rendered unconditionally,
        this sat directly beneath "The provider will not synthesize a document
        this long in one piece" and told the user they could leave the page
        while it ran.
      */}
      {estimate.affordable && estimate.path === "asynchronous" ? (
        <p className="text-muted-foreground flex gap-1.5">
          <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
          Long enough to be generated in the background. You can leave this page
          while it runs.
        </p>
      ) : null}
    </div>
  );
};

export { readLastVoice };
