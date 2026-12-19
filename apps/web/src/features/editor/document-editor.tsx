"use client";

import {
  createGenerationRequestSchema,
  createGenerationResponseSchema,
  createDocumentRequestSchema,
  createDocumentResponseSchema,
  type CreateDocumentResponse,
  type EstimateResponse,
} from "@readalong/shared/contracts";
import { TEXT, formatMicrodollars } from "@readalong/shared/limits";
import {
  deriveTitle,
  describeIssue,
  describeProblem,
  problemIssues,
  validateDraft,
  type DraftProblem,
} from "@readalong/shared/text";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  FileUp,
  Info,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/hooks/use-session";
import { ApiRequestError, apiPost } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/format";
import { MeasurementsReadout } from "./measurements-readout";
import { VoicePanel, readLastVoice } from "@/features/voice/voice-panel";
import { ImportPanel, type ImportOutcome } from "./import/import-panel";
import {
  describeWarning,
  type ConversionWarning,
} from "./import/markdown-to-text";
import { describeRejection, type ImportRejection } from "./import/read-file";
import {
  clearDraft,
  draftHasContent,
  readDraft,
  writeDraft,
  type EditorDraft,
} from "./draft-store";

/**
 * The two-panel editor from D018: plain text on the left, generation
 * configuration on the right. A textarea, not a rich editor — the canonical
 * text is what gets synthesized, so any markup would have to be thrown away
 * again, and throwing it away silently is how text stops matching its audio.
 *
 * Slice 2 of M02 covers four of the six editor states USER_FLOWS.md §8
 * requires: **empty**, **invalid**, **limit reached** and **draft restored**.
 * The remaining two — import warning, unsaved replacement — arrive with the
 * importer in slice 3, because both are things an import does to existing text.
 *
 * Validation runs through `validateDraft` from the shared package, the same
 * function the server calls. That is the point of it living there: the save
 * button cannot be enabled for a document the server will refuse.
 */

const DRAFT_DEBOUNCE_MS = 600;

export const DocumentEditor = () => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const userId = session?.userId ?? null;

  const [title, setTitle] = useState("");
  /**
   * The last title this component derived from the text.
   *
   * How it tells its own suggestion from something the reader typed: while the
   * title still equals what was derived, it keeps following the text; the first
   * manual edit ends that for good. A plain "touched" flag would do the same
   * until an import replaced both fields, after which it would be wrong in
   * whichever direction it was last set.
   */
  const derivedTitleRef = useRef("");
  const [estimate, setEstimate] = useState<EstimateResponse | null>(null);
  const [text, setText] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const [restored, setRestored] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [language, setLanguage] = useState<string | undefined>(undefined);
  /**
   * The chosen voice, seeded from the last one used on this device (D004).
   *
   * A lazy initialiser rather than an effect: it is read once, it is not needed
   * before the first paint, and an effect would re-render the whole editor to
   * deliver a value that was available all along. The key is a device
   * preference, so it survives a reset and does not follow the account.
   */
  const [voiceId, setVoiceId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return readLastVoice();
  });
  /** Warnings from the last Markdown conversion, shown until the next import. */
  const [importWarnings, setImportWarnings] = useState<ConversionWarning[]>([]);
  const [importRejection, setImportRejection] =
    useState<ImportRejection | null>(null);
  /**
   * An import waiting on confirmation because applying it would discard text
   * already in the editor. USER_FLOWS.md §8 calls this "unsaved replacement" —
   * the one editor state that is about losing work rather than being refused,
   * which is why it asks instead of reporting afterwards.
   */
  const [pendingImport, setPendingImport] = useState<ImportOutcome | null>(
    null,
  );

  /**
   * The draft to offer back, **derived** rather than copied into state by an
   * effect.
   *
   * Two conditions suppress it, and both fall out of existing state rather than
   * needing their own: anything already typed (restoring on top of text someone
   * came here to write is the worse failure), so it is offered and never
   * applied automatically.
   *
   * **Typing does not dismiss it.** An earlier version hid the banner on the
   * first keystroke, which made the offered draft unreachable: 600 ms later the
   * debounced write replaced it with whatever single character had just been
   * typed. Only an explicit Restore or Discard resolves the offer, and while it
   * is unresolved no draft is written at all — see the effect below.
   *
   * Written as derived state rather than an effect because the effect version
   * had to `setState` synchronously on mount, which re-renders the whole editor
   * an extra time and is what `react-hooks/set-state-in-effect` exists to
   * catch. Reading storage inside `useMemo` is a synchronous, idempotent read
   * of an external value — safe to repeat, and it barely does.
   */
  const recovered = useMemo<EditorDraft | null>(() => {
    if (userId === null || dismissed) return null;
    const draft = readDraft(userId);
    return draft !== null && draftHasContent(draft) ? draft : null;
  }, [userId, dismissed]);

  /**
   * Once the draft has become a document, no pending write may resurrect it.
   *
   * A ref rather than state, because the check happens inside a timer callback
   * that captured its own closure: the debounced write is scheduled 600 ms out,
   * and saving within that window cleared the draft and navigated away, after
   * which the timer still fired and wrote the just-saved text back as an
   * unsaved draft. The next visit then offered the already-saved document back,
   * and restoring it created a duplicate. The e2e test missed it because it
   * waited out the debounce before clicking — clicking sooner is the normal
   * case.
   */
  const savedRef = useRef(false);

  // Debounced, so a paragraph of typing is one write rather than one per
  // keystroke. FEATURE_ARCHITECTURE.md §2 allows local draft recovery and
  // nothing more — there is no server write on this path at all.
  useEffect(() => {
    if (userId === null || savedRef.current) return;

    // **Nothing is written or cleared while an offer is standing.** This one
    // early return is what prevents both of the draft bugs review found:
    //
    //  - Opening the editor wiped the draft. The effect's first run lands
    //    ~200 ms after mount, once the session resolves, with both fields still
    //    empty — which the clear-on-empty rule below read as "the user deleted
    //    everything". The banner still showed, because it is derived during
    //    render before the effect commits, so Restore worked in that page view
    //    and nowhere after it.
    //  - Typing one character replaced the offered draft with that character,
    //    600 ms later, making the recovered text unreachable.
    //
    // Both reduce to the same rule: an unresolved offer owns the stored draft.
    // Restore and Discard each set `dismissed`, which releases it.
    if (recovered !== null) return;

    if (title.length > 0 || text.length > 0) {
      const timer = window.setTimeout(() => {
        if (savedRef.current) return;
        writeDraft(userId, { title, text });
      }, DRAFT_DEBOUNCE_MS);
      return () => window.clearTimeout(timer);
    }

    // Both fields empty, and no offer standing — so this is the user having
    // deleted everything, not the editor starting empty. Clearing is what makes
    // "delete it all and leave" stick; without it the next visit offered the
    // deleted text back.
    clearDraft(userId);
  }, [userId, title, text, recovered]);

  // Validation is derived from a *deferred* copy of the text, not the live one.
  //
  // Honest note, since the original comment here overstated the case:
  // `validateDraft` on 100 000 characters measures at 1.1 ms for ASCII and
  // 1.5 ms for mixed CJK and emoji, so running it inside the keystroke would
  // not in fact be perceptible. The deferral is precautionary — it keeps the
  // textarea responsive if the rule set grows — and not a fix for an observed
  // problem. It could be removed, along with `measuring` and the click-time
  // snapshot below, if the extra state stops earning its keep.
  const deferredText = useDeferredValue(text);
  const deferredTitle = useDeferredValue(title);
  const validation = useMemo(
    () => validateDraft(deferredTitle, deferredText),
    [deferredTitle, deferredText],
  );
  // True while the deferred copy is behind, so the readout can say the counts
  // are catching up rather than silently showing stale ones.
  const measuring = deferredText !== text || deferredTitle !== title;

  /**
   * One key per editing session, sent with the create request.
   *
   * Without it an ambiguous failure duplicates the document: the POST reaches
   * the handler, the write commits, and the response is then lost — a dropped
   * connection, or a contract error while parsing it. The user sees "Could not
   * save. Your text is still here", clicks Save again, and now owns two copies
   * of the same document. The key makes that second click a no-op on a server
   * that honours it, which is the shape M02's generation endpoint needs anyway
   * (ARCHITECTURE.md §8) — and the mock does not honour it yet, which is itself
   * worth knowing before the real one has to.
   */
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  );

  const create = useMutation<CreateDocumentResponse, Error>({
    mutationFn: () =>
      apiPost(
        "/api/v1/documents",
        createDocumentRequestSchema.parse({ title, text }),
        createDocumentResponseSchema,
        { idempotencyKey },
      ),
    onError: (error) => {
      // Rotate the key after a *definite* rejection. The key exists to make an
      // ambiguous retry safe — same body, unknown outcome — but a 4xx is a
      // decided answer, and the user's next click carries edited text. Reusing
      // the key with a different body is what a server honouring it answers
      // with IDEMPOTENCY_CONFLICT, leaving the editor stuck until a reload.
      // A 5xx or a lost response keeps the key, which is the case it is for.
      if (
        error instanceof ApiRequestError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        setIdempotencyKey(crypto.randomUUID());
      }
    },
    onSuccess: (response) => {
      // The draft became a document. Leaving it behind would offer it back on
      // the next visit and overwrite whatever had been written since. The ref
      // is set first so any already-scheduled debounced write declines to run.
      savedRef.current = true;
      if (userId !== null) clearDraft(userId);
      void queryClient.invalidateQueries();

      /**
       * Generate, if that is what was asked for — then navigate either way.
       *
       * Deliberately *not* awaited before navigating: the document exists now,
       * and its page is where the job belongs. A refusal — quota, concurrency,
       * storage — surfaces there against a document that was saved, which is the
       * honest outcome. The alternative, holding the editor until the provider
       * answers, risks losing the text to a failure that has nothing to do with
       * it.
       */
      if (intentRef.current === "generate" && voiceId !== null) {
        generate.mutate({ documentId: response.document.id, voiceId });
      }
      router.push(`/documents/${response.document.id}`);
    },
  });

  /**
   * The generation started from the editor.
   *
   * Errors are deliberately swallowed here: the reader has already been sent to
   * the document page, where the job list and the generate panel report the real
   * state. Surfacing a failure on a screen that has been navigated away from
   * would be a message nobody sees, and a second message about the same event
   * for anyone who navigates back.
   */
  const generate = useMutation({
    mutationFn: ({
      documentId,
      voiceId: voice,
    }: {
      documentId: string;
      voiceId: string;
    }) =>
      apiPost(
        `/api/v1/generations`,
        createGenerationRequestSchema.parse({ documentId, voiceId: voice }),
        createGenerationResponseSchema,
        { idempotencyKey: crypto.randomUUID() },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries();
    },
  });

  /** Which button was pressed, read by `create`'s success handler. */
  const intentRef = useRef<"save" | "generate">("save");

  /**
   * What the save button acts on. **Validated at click time, against the live
   * text — not the deferred copy the display uses.**
   *
   * The two are different snapshots, and on a large paste the deferred one lags
   * by hundreds of milliseconds. Gating on it meant a click inside that window
   * either showed a problem list describing the *previous* state — "Add some
   * text to read" against a full textarea — or passed the gate and posted text
   * the editor had never validated, surfacing as the generic "Could not save"
   * instead of the editor's own list.
   *
   * So the deferred validation drives the counts and the problem list, and this
   * one decides. They are the same function, so they cannot disagree about the
   * rules — only about which keystroke they have caught up to.
   */
  const [submittedProblems, setSubmittedProblems] = useState<
    DraftProblem[] | null
  >(null);

  /**
   * Set the text, and follow it with the title while the title is still ours.
   *
   * The title used to be a required field you filled before the app would take
   * your text. A paste usually carries its own name — a first line, a heading —
   * so this offers that as the default and gets out of the way the moment it is
   * edited.
   */
  const applyText = (next: string) => {
    setText(next);
    if (title === derivedTitleRef.current) {
      const derived = deriveTitle(next);
      derivedTitleRef.current = derived;
      // An empty derivation does not clear a title: deleting all the text should
      // not also delete the name the reader may have typed over it.
      if (derived.length > 0) setTitle(derived);
    }
  };

  const applyImport = (outcome: ImportOutcome) => {
    const imported = outcome.title ?? deriveTitle(outcome.text);
    derivedTitleRef.current = imported;
    setTitle(imported);
    setText(outcome.text);
    setImportWarnings(outcome.warnings);
    setImportRejection(null);
    setPendingImport(null);
    setSubmittedProblems(null);
    // An import is a deliberate replacement, so it resolves any standing draft
    // offer — otherwise the banner would sit on top of freshly imported text
    // offering to replace it with something older.
    setDismissed(true);
  };

  const attemptSave = ({ thenGenerate }: { thenGenerate: boolean }) => {
    intentRef.current = thenGenerate ? "generate" : "save";
    setSubmitted(true);
    const live = validateDraft(title, text);
    if (!live.ok) {
      setSubmittedProblems(live.problems);
      return;
    }
    setSubmittedProblems(null);
    create.mutate();
  };

  // Problems are hidden until the first save attempt, except the counts, which
  // are always live. An empty editor that opens covered in red errors reads as
  // broken rather than as empty.
  //
  // Prefer the click-time list when there is one: it describes the text that
  // was actually submitted. The deferred list is the fallback for keystrokes
  // after that click.
  const problems =
    submittedProblems ?? (validation.ok ? [] : validation.problems);
  const showProblems = submitted && problems.length > 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">New reading</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Paste or type plain text. Formatting is not kept — the text below is
          exactly what gets read aloud.
        </p>
      </div>

      {recovered !== null ? (
        <Alert>
          <RotateCcw aria-hidden />
          <AlertTitle>Unsaved draft from this device</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>
              You were editing{" "}
              {recovered.title.trim().length > 0 ? (
                <span className="font-medium">
                  &ldquo;{recovered.title}&rdquo;
                </span>
              ) : (
                "an untitled document"
              )}{" "}
              {formatTimestamp(recovered.savedAt)}.
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() => {
                  setTitle(recovered.title);
                  setText(recovered.text);
                  setRestored(true);
                  // Resolves the offer. Typing no longer dismisses the banner,
                  // so without this it would keep offering the draft it just
                  // applied — and keep suppressing draft writes.
                  setDismissed(true);
                }}
              >
                Restore it
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (userId !== null) clearDraft(userId);
                  setDismissed(true);
                }}
              >
                Discard
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {restored ? (
        <p className="text-muted-foreground text-xs">
          Draft restored. It is still unsaved.
        </p>
      ) : null}

      {/*
        `min-w-0` on the column, not only in the desktop template.
        
        A grid item's default `min-width: auto` refuses to shrink below its
        content's minimum, and the textarea carries `field-sizing: content` — so
        a 1 000-character word with no break opportunity (a pasted URL, a base64
        blob) made the column, and with it the whole page, 8 800 px wide. The
        `minmax(0,1fr)` in the `lg` template fixes it there; below that
        breakpoint the grid has no template at all, which is exactly where a
        phone lives.
      */}
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="document-title">Title</Label>
            <Input
              id="document-title"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                // Drops the click-time list. Without this the error from a
                // previous Save survives every later edit — "Add some text to
                // read." stayed on screen, and `aria-invalid` stayed true,
                // against a textarea that had since been filled in.
                setSubmittedProblems(null);
              }}
              placeholder="Meditations, Book II"
              aria-describedby="title-help"
              aria-invalid={
                showProblems &&
                problems.some((problem) => problem.code.startsWith("TITLE_"))
              }
            />
            <p id="title-help" className="text-muted-foreground text-xs">
              Up to {TEXT.maxTitleCodePoints} characters.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="document-text">Text</Label>
            <Textarea
              id="document-text"
              value={text}
              onChange={(event) => {
                applyText(event.target.value);
                setSubmittedProblems(null);
              }}
              placeholder="Paste or type the text you want read aloud."
              className="min-h-[24rem] font-sans leading-relaxed"
              // Points at the readout that holds the actual numbers, and at
              // the problem list when one is shown. It used to point at an
              // sr-only span that only *named* the counts, so a screen-reader
              // user focusing the textarea heard a description containing no
              // data — and the error alert went unreferenced while
              // `aria-invalid` was true.
              aria-describedby={
                showProblems
                  ? "text-measurements text-problems"
                  : "text-measurements"
              }
              aria-invalid={
                showProblems &&
                problems.some((problem) => problem.code.startsWith("TEXT_"))
              }
            />
            {/*
              Counts come from `validation.measurements` on both branches, not
              only on success. The moment they matter most is when the document
              is over the limit, and a counter that blanks out then says "too
              long" while hiding by how much.
            */}
            <MeasurementsReadout
              id="text-measurements"
              measurements={validation.measurements}
              approximate={!validation.ok && validation.measurementsAreRaw}
              stale={measuring}
              className="text-muted-foreground"
            />
          </div>

          {/*
            These sit beside the import control rather than at the top of the
            page. Rendered up there they were above the fold on a laptop once
            the textarea had content, so choosing a file produced no visible
            change at all — nothing scrolled, nothing took focus, and the
            confirmation that was waiting on an answer was off screen.
          */}
          {pendingImport !== null ? (
            <Alert>
              <FileUp aria-hidden />
              <AlertTitle>Replace what is in the editor?</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>
                  Importing{" "}
                  <span className="font-medium">
                    &ldquo;{pendingImport.filename}&rdquo;
                  </span>{" "}
                  {recovered !== null && title.length === 0 && text.length === 0
                    ? "will discard the unsaved draft above, which is the only copy of it."
                    : "will replace the text you have now. That text is not saved anywhere."}
                </p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => applyImport(pendingImport)}>
                    Replace it
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setPendingImport(null)}
                  >
                    Keep what I have
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          {importRejection !== null ? (
            <Alert variant="destructive">
              <AlertTriangle aria-hidden />
              <AlertTitle>That file could not be imported</AlertTitle>
              <AlertDescription>
                {describeRejection(importRejection)}
              </AlertDescription>
            </Alert>
          ) : null}

          {importWarnings.length > 0 ? (
            <Alert>
              <Info aria-hidden />
              <AlertTitle>Some of the file was not kept</AlertTitle>
              <AlertDescription>
                <p className="mb-2">
                  The text below is what will be read aloud. Everything left out
                  is listed here rather than disappearing quietly.
                </p>
                <ul className="list-disc space-y-1 pl-4">
                  {importWarnings.map((warning) => (
                    <li key={warning.code}>{describeWarning(warning)}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          <ImportPanel
            disabled={create.isPending}
            onRejected={(rejection) => {
              setImportRejection(rejection);
              setImportWarnings([]);
              // Drops any prompt still waiting on an earlier file. Leaving it
              // up showed the rejection and "Replace what is in the editor?"
              // together, so "Replace it" looked like confirming the file the
              // user had just been told was rejected — and applied a different
              // one.
              setPendingImport(null);
            }}
            onImported={(outcome) => {
              // Ask before discarding work — and a **standing draft offer is
              // work**, even though both fields are empty.
              //
              // Checking only the fields lost the recovered text outright:
              // reopen the editor with a draft on offer, import a file, and it
              // applied with no prompt, `applyImport` dismissed the banner
              // along with the only route to Restore, and the debounced write
              // then replaced the stored draft 600 ms later. Unrecoverable —
              // the exact loss this prompt exists to prevent.
              if (recovered !== null || title.length > 0 || text.length > 0) {
                setPendingImport(outcome);
                setImportRejection(null);
                return;
              }
              applyImport(outcome);
            }}
          />

          {showProblems ? (
            <Alert variant="destructive" id="text-problems">
              <AlertTriangle aria-hidden />
              <AlertTitle>This cannot be saved yet</AlertTitle>
              <AlertDescription>
                <ul className="list-disc space-y-1 pl-4">
                  {problems.map((problem) => (
                    <li key={problem.code}>
                      {describeProblem(problem)}
                      {problemIssues(problem).length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                          {problemIssues(problem)
                            .slice(0, 5)
                            .map((issue) => (
                              <li key={`${issue.code}-${issue.index}`}>
                                {describeIssue(issue)}
                              </li>
                            ))}
                          {problemIssues(problem).length > 5 ? (
                            <li>
                              and {problemIssues(problem).length - 5} more of
                              the same
                            </li>
                          ) : null}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          {create.isError ? (
            <Alert variant="destructive">
              <AlertTriangle aria-hidden />
              <AlertTitle>Could not save</AlertTitle>
              <AlertDescription>
                {create.error instanceof ApiRequestError
                  ? create.error.message
                  : "Something went wrong. Your text is still here."}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              {/*
                The paid action is the primary one, and it names its price.
                Making the money press the quiet secondary button is the usual
                way to be careful about it, and it is the wrong way: it hides the
                cost rather than stating it. The figure on the control is what
                makes a deliberate press deliberate.
              */}
              <Button
                onClick={() => attemptSave({ thenGenerate: true })}
                // A Generate button that cannot generate must not look pressable:
                // without a voice it used to save the document and start nothing,
                // which is the worst of both answers.
                disabled={
                  create.isPending || generate.isPending || voiceId === null
                }
              >
                {create.isPending || generate.isPending ? (
                  <Loader2 className="animate-spin" aria-hidden />
                ) : (
                  <Sparkles aria-hidden />
                )}
                {estimate === null
                  ? "Generate"
                  : `Generate for ${formatMicrodollars(estimate.reservedMicrodollars)}`}
              </Button>

              <Button
                variant="outline"
                onClick={() => attemptSave({ thenGenerate: false })}
                disabled={create.isPending || generate.isPending}
              >
                <Save aria-hidden />
                Save without audio
              </Button>
            </div>

            <p className="text-muted-foreground text-xs">
              {estimate !== null && !estimate.affordable
                ? "This is more than the allowance left this month, so generating will be refused — saving still works."
                : "Saving keeps the text; generating also reserves the cost above. A reservation is the worst case, not a quote."}
            </p>
          </div>
        </div>

        <VoicePanel
          text={text}
          language={language}
          voiceId={voiceId}
          onVoiceChange={setVoiceId}
          onLanguageChange={setLanguage}
          onEstimateChange={setEstimate}
        />
      </div>
    </div>
  );
};
