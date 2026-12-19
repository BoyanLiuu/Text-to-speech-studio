"use client";

import {
  createGenerationRequestSchema,
  createGenerationResponseSchema,
  voiceCatalogSchema,
  type CreateGenerationResponse,
  type VoiceCatalog,
} from "@readalong/shared/contracts";
import {
  GENERATION_SCENARIOS,
  SCENARIO_LABELS,
  type GenerationScenario,
} from "@readalong/shared/generation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCheck, Loader2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ApiRequestError, apiGet, apiPost } from "@/lib/api-client";

/**
 * Starting a generation from a document's page.
 *
 * Generation is explicit and never implicit — nothing on this screen spends
 * money without a click, and the click is on a button that says what it will
 * do (USER_FLOWS.md §2).
 */
export const GeneratePanel = ({
  documentId,
  suggestedVoiceId,
  languageCode,
}: {
  documentId: string;
  /** The voice of an existing recording, or the one last used on this device. */
  suggestedVoiceId: string | null;
  /** The document's language, used to narrow the catalog. */
  languageCode: string | null;
}) => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [scenario, setScenario] = useState<GenerationScenario>("success");
  const [chosenVoice, setChosenVoice] = useState<string | null>(null);

  /**
   * The catalog, so a voice can be chosen here.
   *
   * Without this the panel depended entirely on a suggestion — an existing
   * recording's voice, or one remembered from the editor — so a document with
   * neither could never be generated from at all. That is the normal state of
   * a document imported and saved without visiting the editor's voice panel.
   */
  const catalog = useQuery<VoiceCatalog>({
    queryKey: ["voices", languageCode ?? "all"],
    queryFn: ({ signal }) =>
      apiGet(
        `/api/v1/voices${languageCode === null ? "" : `?language=${encodeURIComponent(languageCode)}`}`,
        voiceCatalogSchema,
        { signal },
      ),
    staleTime: 60 * 60 * 1000,
  });

  const available = catalog.data?.voices ?? [];
  // The suggestion wins when the catalog still offers it; otherwise the first
  // voice that can read this document. Never null once the catalog has loaded,
  // so the button is never permanently disabled.
  const voiceId =
    chosenVoice ??
    (suggestedVoiceId !== null &&
    available.some((voice) => voice.id === suggestedVoiceId)
      ? suggestedVoiceId
      : (available[0]?.id ?? null));

  const generate = useMutation<CreateGenerationResponse, Error>({
    mutationFn: () =>
      apiPost(
        "/api/v1/generations",
        createGenerationRequestSchema.parse({
          documentId,
          voiceId,
          scenario,
        }),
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
    <div className="space-y-3 rounded-md border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Generate a recording</h2>
        <Badge variant="outline" className="font-mono text-[10px]">
          MOCK
        </Badge>
      </div>

      {/*
        Development-only. Every state in the flow inventory has to be reachable
        deliberately — MSW answers from the service worker, so a scenario cannot
        be injected from outside and has to be requested instead. The real
        endpoint has no such field: a job does what the provider does.
      */}
      <div className="space-y-1.5">
        <Label htmlFor="generation-scenario">Simulate</Label>
        <select
          id="generation-scenario"
          value={scenario}
          onChange={(event) =>
            setScenario(event.target.value as GenerationScenario)
          }
          className="border-input bg-background h-9 w-full cursor-pointer rounded-md border px-3 text-sm"
        >
          {GENERATION_SCENARIOS.map((option) => (
            <option key={option} value={option}>
              {SCENARIO_LABELS[option]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="generation-voice">Voice</Label>
        <select
          id="generation-voice"
          value={voiceId ?? ""}
          disabled={catalog.isPending || available.length === 0}
          onChange={(event) => setChosenVoice(event.target.value)}
          className="border-input bg-background h-9 w-full cursor-pointer rounded-md border px-3 text-sm"
        >
          {available.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.name} — {voice.languageName}
            </option>
          ))}
        </select>
      </div>

      <Button
        className="w-full"
        disabled={voiceId === null || generate.isPending}
        onClick={() => generate.mutate()}
      >
        {generate.isPending ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : (
          <Sparkles aria-hidden />
        )}
        {catalog.isPending
          ? "Loading voices"
          : voiceId === null
            ? "No voice can read this"
            : "Generate"}
      </Button>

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
            {refused.code === "CONCURRENCY_EXCEEDED"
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
