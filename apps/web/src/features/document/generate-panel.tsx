"use client";

import {
  type JobSummary,
  createGenerationRequestSchema,
  createGenerationResponseSchema,
  type CreateGenerationResponse,
  type EstimateResponse,
  type VoiceCatalog,
} from "@readalong/shared/contracts";
import type { ApiErrorCode } from "@readalong/shared/domain";
import { formatMicrodollars } from "@readalong/shared/limits";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCheck, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { voiceCatalogQuery } from "@/features/voice/catalog-query";
import { JobRow } from "@/features/home/job-row";
import { VoicePanel } from "@/features/voice/voice-panel";
import { ApiRequestError, apiPost } from "@/lib/api-client";
import { MOCK_API_ENABLED } from "@/mocks/enabled";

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
  runningJobs,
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
  /** The jobs working on this document right now, newest first. */
  runningJobs: readonly JobSummary[];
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
    onSuccess: (response) => {
      void queryClient.invalidateQueries();

      /**
       * A toast, not an inline alert.
       *
       * The panel beside it already changed — it now shows the running stages in
       * place of the voice form — so a block of text saying "Started" repeated
       * what was visible two inches above it and then stayed there. What was
       * actually missing was acknowledgement that the click landed, which is
       * what a toast is for.
       *
       * A cache hit is the exception and keeps its inline alert. Nothing
       * started, so nothing on the page changed — and that is precisely when a
       * message has to stay put rather than remove itself after four seconds.
       * "Nothing was charged" is also worth being able to re-read.
       */
      if (response.cached) return;

      toast.success("Generating", {
        description:
          "It carries on without you — you can leave this page. Each word is synthesized separately, so it takes a few minutes.",
        action: { label: "Watch it", onClick: () => router.push("/jobs") },
      });
    },
  });

  const refused =
    generate.error instanceof ApiRequestError ? generate.error : null;

  /**
   * While something is being made, the progress is the panel.
   *
   * A voice list and a cost breakdown answer "what shall I make" — a question
   * already answered, and unanswerable again until this finishes. Leaving them
   * in front of the reader put the one control that cannot act where the status
   * should be, and the status itself a tab away under Activity: generation looks
   * stuck because the page showing it is not the page you are on.
   *
   * Stages and their states, never a percentage or an estimated finish. §3
   * forbids both and the reason is not pedantry — the provider reports neither,
   * so any number here would be invented, and a reader who learns the number is
   * invented stops trusting the ones that are real.
   *
   * The form stays reachable, because making a second recording in another
   * voice is legitimate and the previous copy already offered it. It is just no
   * longer the first thing on the page.
   */
  const inFlight = runningJobs.length > 0;

  return (
    // No border of its own. The picker inside is a `Card`, and a card inside a
    // bordered box is two frames around one thing.
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {inFlight ? "Being made now" : "Generate a recording"}
        </h2>
        {/*
          Only when the mock is actually answering.

          It was unconditional, so a real build badged its own real generation
          `MOCK` — against a real backend, a real worker and real `say`. A label
          that is wrong about which system you are looking at is worse than no
          label, because the whole point of it is to tell you that.

          `MOCK_API_ENABLED` reads a `NEXT_PUBLIC_` variable inlined at build
          time, so this disappears from the bundle rather than being hidden in it.
        */}
        {MOCK_API_ENABLED ? (
          <Badge variant="outline" className="font-mono text-[10px]">
            MOCK
          </Badge>
        ) : null}
      </div>

      {inFlight ? (
        <>
          <ul className="divide-y rounded-md border">
            {runningJobs.map((job) => (
              <li key={job.id} className="px-3 py-3">
                <JobRow job={job} />
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-sm">
            This updates itself — you can leave the page. Each word is
            synthesized separately so the timings are measured rather than
            guessed, which is why it is slow.
          </p>
        </>
      ) : null}

      {/*
        The form itself: in the flow when nothing is running, behind a disclosure
        when something is. A `<details>` with an `sr-only` summary was the first
        attempt and is worse than it looks — a screen reader announces a
        collapsible section with nothing to collapse, and a controlled `open`
        attribute with no `onToggle` fights whoever toggled it.
      */}
      <GenerateForm inFlight={inFlight}>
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
            Choose another voice to make a second recording, or wait for this
            one to finish.
          </p>
        ) : null}
      </GenerateForm>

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

      {refused !== null ? (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>
            {REFUSAL_TITLES[refused.code] ?? "Could not start"}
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

/**
 * What each refusal is called, where the server's code is the key.
 *
 * A lookup rather than the six-deep ternary chain this replaced, which read as
 * though each condition were the complement of the one before. The fallback is
 * deliberate and unchanged: a code this does not know is "Could not start",
 * because the message beneath it comes from the server and says the real thing.
 *
 * `GENERATION_DISABLED` is new here, and it is the reason the chain was worth
 * touching: without an entry a deliberate pause rendered as "Could not start",
 * which reads as a fault in the product rather than a decision somebody made.
 */
const REFUSAL_TITLES: Partial<Record<ApiErrorCode, string>> = {
  DUPLICATE_IN_FLIGHT: "Already being made",
  CONCURRENCY_EXCEEDED: "Too many running at once",
  QUOTA_EXCEEDED: "Not enough allowance left",
  STORAGE_EXCEEDED: "Not enough storage left",
  RATE_LIMITED: "Daily limit reached",
  GENERATION_DISABLED: "Generating is paused",
};

/**
 * The voice form: in the flow normally, behind a disclosure while generating.
 *
 * One subtree either way rather than two branches rendering the same children,
 * which is what keeps the picker, the estimate and the button from drifting
 * between the two states.
 */
const GenerateForm = ({
  inFlight,
  children,
}: {
  inFlight: boolean;
  children: ReactNode;
}) =>
  inFlight ? (
    <details>
      <summary className="text-muted-foreground cursor-pointer list-none text-sm underline underline-offset-4">
        Make another recording in a different voice
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  ) : (
    <div className="space-y-3">{children}</div>
  );
