"use client";

import {
  createGenerationRequestSchema,
  createGenerationResponseSchema,
  type CreateGenerationResponse,
  type EstimateResponse,
  type VoiceCatalog,
} from "@readalong/shared/contracts";
import { formatMicrodollars } from "@readalong/shared/limits";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCheck, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { voiceCatalogQuery } from "@/features/voice/catalog-query";
import { VoicePanel } from "@/features/voice/voice-panel";
import { ApiRequestError, apiPost } from "@/lib/api-client";

/**
 * Starting a generation from a document's page.
 *
 * Generation is explicit and never implicit — nothing on this screen spends
 * money without a click, and the click is on a button that says what it will
 * do (USER_FLOWS.md §2).
 *
 * The voice is chosen through the same `VoicePanel` the editor uses, rather
 * than through a control of this screen's own. Two reasons it is worth the
 * reuse. The picker carries things a `<select>` of names cannot: the language
 * filter, the per-voice sample buttons, the note that the catalog has not been
 * checked against the account — and a second copy of the choice would have had
 * to grow all of it again or quietly do without. And it brings the estimate,
 * which this screen had no way to show at all: the button here said "Generate
 * with Joanna" while the editor's said what it would cost, so the same decision
 * was priced on one screen and not the other.
 *
 * It replaced a collapsed `Voice Joanna [Change]` row, which asked for a click
 * before it would let the voice be changed at all.
 */
export const GeneratePanel = ({
  documentId,
  currentText,
  suggestedVoiceId,
  languageCode,
  busyVoiceIds,
}: {
  documentId: string;
  /**
   * The document's current text, for the estimate.
   *
   * Passed rather than fetched: the detail query already has it, and the cost
   * has to be of the text a generation would actually read.
   */
  currentText: string;
  /** The voice of an existing recording, or the one last used on this device. */
  suggestedVoiceId: string | null;
  /** The document's language, used as the picker's initial filter. */
  languageCode: string | null;
  /**
   * Voices already making a recording of this document.
   *
   * Per voice rather than a plain "something is running", because the two are
   * different questions. A second voice while the first runs is a thing to
   * want; the same voice twice is never anything but a double click, and the
   * cache cannot catch it — it matches finished recordings, and a running job
   * has none.
   */
  busyVoiceIds: readonly string[];
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [voiceId, setVoiceId] = useState<string | null>(suggestedVoiceId);
  const [language, setLanguage] = useState<string | undefined>(
    languageCode ?? undefined,
  );
  const [estimate, setEstimate] = useState<EstimateResponse | null>(null);

  /**
   * The catalog, only to name the chosen voice on the button.
   *
   * The same query the picker beside it runs — same key, same options, so
   * TanStack answers this from the cache and no second request is made. Reading
   * the name from a static list instead would be a copy of the catalog that
   * nothing keeps in step with the one the API serves.
   */
  const catalog = useQuery<VoiceCatalog>(voiceCatalogQuery(language));
  const chosenVoiceName =
    catalog.data?.voices.find((voice) => voice.id === voiceId)?.name ?? null;

  /**
   * Whether the chosen voice is one the loaded catalog actually offers.
   *
   * The suggestion is a remembered device preference, so it can be a voice
   * this document's language filter excludes — last used Mizuki, now opening a
   * Spanish document. The picker says so and prices nothing, but the button sat
   * enabled above it and the press came back as "No voice called Mizuki". The
   * old collapsed control could not reach this state because it silently
   * replaced the suggestion with the first voice in the list; saying so is
   * better than substituting.
   */
  const voiceIsListed =
    voiceId !== null &&
    (catalog.data === undefined ||
      catalog.data.voices.some((voice) => voice.id === voiceId));

  const busy = voiceId !== null && busyVoiceIds.includes(voiceId);

  const generate = useMutation<CreateGenerationResponse, Error>({
    mutationFn: () =>
      apiPost(
        "/api/v1/generations",
        // No `scenario`: the UI asks for a generation, not for an outcome. The
        // field stays on the request because the other four lifecycles still
        // have to be reachable — MSW answers from the service worker, so a
        // scenario cannot be injected from outside and has to be requested —
        // but asking is now something only a test does, the same route
        // `refuse` has always taken. The handler treats its absence as the
        // success schedule.
        createGenerationRequestSchema.parse({ documentId, voiceId }),
        createGenerationResponseSchema,
        // One key per attempt, so a *retried* POST replays and a deliberate
        // second generation does not. It had been
        // `documentId:voiceId:scenario`, which is a key for the request's
        // content rather than for the attempt: honoured, it would have refused
        // every regeneration of the same document in the same voice as a
        // conflict. The handler keeps a replay cache; without one the comment
        // here was a promise nothing kept.
        { idempotencyKey: crypto.randomUUID() },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  });

  const refused =
    generate.error instanceof ApiRequestError ? generate.error : null;

  return (
    // No border of its own. The picker inside is a `Card`, and a card inside a
    // bordered box is two frames around one thing.
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Generate a recording</h2>
        <Badge variant="outline" className="font-mono text-[10px]">
          MOCK
        </Badge>
      </div>

      <VoicePanel
        text={currentText}
        language={language}
        voiceId={voiceId}
        onVoiceChange={setVoiceId}
        onLanguageChange={setLanguage}
        onEstimateChange={setEstimate}
      />

      <Button
        className="w-full"
        disabled={!voiceIsListed || generate.isPending || busy}
        onClick={() => generate.mutate()}
      >
        {generate.isPending || busy ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : (
          <Sparkles aria-hidden />
        )}
        {catalog.isPending
          ? "Loading voices"
          : catalog.data?.voices.length === 0
            ? "No voice can read this"
            : !voiceIsListed
              ? "Choose a voice"
              : busy
                ? `Already being made with ${chosenVoiceName ?? voiceId}`
                : // The price when it is known, as on the editor's button: the
                  // figure on the control is what makes a deliberate press
                  // deliberate. `Generate with <voice>` while the estimate is in
                  // flight, because the voice is the other thing worth confirming
                  // and the panel above already names the cost.
                  estimate !== null
                  ? `Generate for ${formatMicrodollars(estimate.reservedMicrodollars)}`
                  : chosenVoiceName === null
                    ? "Generate"
                    : `Generate with ${chosenVoiceName}`}
      </Button>

      {/*
        Said once the button is disabled, because a disabled control that only
        restates its own state answers nothing — the question it provokes is
        "then what do I do", and the answer is "change the voice, or wait".
      */}
      {busy ? (
        <p className="text-muted-foreground text-sm">
          Choose another voice to make a second recording, or wait for this one
          to finish.
        </p>
      ) : null}

      {generate.data?.cached === true ? (
        <Alert>
          <CheckCheck aria-hidden />
          <AlertTitle>This already exists</AlertTitle>
          <AlertDescription>
            A recording of this text in this voice is already here, so nothing
            was generated and nothing was charged.
          </AlertDescription>
        </Alert>
      ) : null}

      {generate.data?.job != null ? (
        <Alert>
          <Sparkles aria-hidden />
          <AlertTitle>Started</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>
              It is running now. You can leave this page — it carries on without
              you.
            </p>
            <Button size="sm" onClick={() => router.push("/jobs")}>
              Watch it
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {refused !== null ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>
            {refused.code === "DUPLICATE_IN_FLIGHT"
              ? "Already being made"
              : refused.code === "CONCURRENCY_EXCEEDED"
                ? "Too many running at once"
                : refused.code === "QUOTA_EXCEEDED"
                  ? "Not enough allowance left"
                  : refused.code === "STORAGE_EXCEEDED"
                    ? "Not enough storage left"
                    : refused.code === "RATE_LIMITED"
                      ? "Daily limit reached"
                      : "Could not start"}
          </AlertTitle>
          <AlertDescription className="space-y-1.5">
            <p>{refused.message}</p>
            {/*
              The reassurance that matters on every refusal: a request that was
              refused took no reservation and used no slot, so nothing has to be
              cleaned up.
            */}
            <p>Nothing was started, reserved or charged.</p>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
};
