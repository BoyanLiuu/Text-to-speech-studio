"use client";

import {
  readerBundleSchema,
  type ReaderBundle,
  type ReaderUnavailableReason,
} from "@readalong/shared/contracts";
import {
  compileMarks,
  findIndexAtOffset,
  splitParagraphs,
  type CompiledMarks,
} from "@readalong/shared/reader";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Info, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  parseBoolean,
  parseOneOf,
  serializeBoolean,
  serializeOneOf,
  usePreference,
} from "@/hooks/use-preference";
import { apiGet } from "@/lib/api-client";
import { MOCK_IDENTITIES } from "@/mocks/identities";
import { activeIdentityKey } from "@/mocks/session";
import {
  readProgress,
  resumePosition,
  writeProgress,
} from "./reading-progress";
import { ExportPanel } from "@/features/export/export-panel";
import { supportsHighlights } from "./highlight-painter";
import { ReaderDocument } from "./reader-document";
import { ReaderPlayer, formatClock } from "./reader-player";
import { useReaderEngine } from "./use-reader-engine";

/**
 * The reader: text, audio, and the highlight that ties them together.
 *
 * The text shown is the recording's **snapshot**, never the document's current
 * text. D011: a recording made before an edit stays playable against the words
 * it actually says, and showing today's text beside yesterday's audio is how a
 * reader concludes the synchronization is broken when it is exactly right.
 */

/**
 * Parsers, built once at module scope.
 *
 * Not inline. `usePreference` memoizes `getSnapshot` on the parser's identity,
 * so a freshly built `parseBoolean(true)` on every render makes
 * `useSyncExternalStore` tear down and re-subscribe — six listeners, several
 * times a second, for the whole of playback.
 */
const WORD_HIGHLIGHT_PARSER = parseBoolean(true);
const SENTENCE_HIGHLIGHT_PARSER = parseBoolean(true);
const AUTO_FOLLOW_PARSER = parseBoolean(true);
const SERIF_PARSER = parseBoolean(false);

/** §5: font 14–28, 18 the default. */
const FONT_SIZES = [14, 16, 18, 20, 24, 28] as const;
const FONT_SIZE_PARSER = parseOneOf<number>(FONT_SIZES, 18);

/** §5's three measures, in pixels of line length. */
const MEASURES = [560, 720, 960] as const;
const MEASURE_PARSER = parseOneOf<number>(MEASURES, 720);

/**
 * How often a position is written while playing.
 *
 * §5 says "periodically", without a figure. Ten seconds is a position worth at
 * most ten seconds of replay, against one write — the stored value is tiny and
 * the alternative, writing per tick, is sixty writes a second into a synchronous
 * API that blocks the main thread.
 */
const SAVE_INTERVAL_MS = 10_000;

/** The signed-in owner's id, or null. */
const currentUserId = (): string | null => {
  const key = activeIdentityKey();
  return key === null ? null : MOCK_IDENTITIES[key].userId;
};

const UNAVAILABLE_COPY: Record<
  ReaderUnavailableReason,
  { title: string; body: string }
> = {
  SIMULATED_RECORDING: {
    title: "This recording was simulated",
    body: "The generation flow is complete and this job really did run, but no speech was synthesized — there is no provider behind it yet. Attaching some other recording's audio and timings to this text would make the reader look like it worked while highlighting the wrong words, so nothing is attached at all.",
  },
  ASSETS_PENDING: {
    title: "The audio is not ready",
    body: "The recording exists but its files are still being written. Nothing is lost; come back in a moment.",
  },
  ASSETS_DELETED: {
    title: "This recording is being removed",
    body: "Its files are being deleted. The row stays until removal is confirmed, because storage is only released once it is — so it is listed and unplayable rather than quietly gone.",
  },
};

/**
 * Where the reader's bundle comes from.
 *
 * The private workspace asks the API; the public demo reads committed files. One
 * query either way, so there is no conditional hook and no second copy of this
 * screen — the alternative was extracting a 700-line shell for two containers to
 * share, which would have made the demo a different code path from the thing it
 * is demonstrating.
 */
export type ReaderSource =
  | { readonly kind: "api"; readonly versionId: string }
  | { readonly kind: "static"; readonly demoId: string };

/**
 * Build a bundle from the committed fixture files.
 *
 * No API, no identity, no service worker. D025 keeps every public surface off
 * the generation path, and this is what that means in practice: the demo reads
 * `public/fixtures/<id>/` directly and would work on a static host.
 */
const fetchStaticBundle = async (
  demoId: string,
  signal: AbortSignal,
): Promise<ReaderBundle> => {
  const base = `/fixtures/${demoId}`;
  const [manifestResponse, textResponse] = await Promise.all([
    fetch(`${base}/manifest.json`, { signal }),
    fetch(`${base}/text.txt`, { signal }),
  ]);
  if (!manifestResponse.ok || !textResponse.ok) {
    throw new Error("That demo could not be found.");
  }

  const manifest = (await manifestResponse.json()) as {
    title: string;
    languageCode: string;
    voice: string;
    durationMs: number;
    synthetic: boolean;
  };
  const snapshotText = await textResponse.text();

  return readerBundleSchema.parse({
    version: {
      id: `demo_${demoId}`,
      documentId: `demo_${demoId}`,
      snapshotId: `demo_${demoId}`,
      // The demo needs no real hash: nothing here compares snapshots, because
      // there is one text and one recording and they shipped together.
      snapshotHash: "0".repeat(64),
      capability: "FULL",
      compatibility: "CURRENT",
      voiceId: manifest.voice,
      languageCode: manifest.languageCode,
      durationMs: manifest.durationMs,
      sizeBytes: 0,
      deleting: false,
      createdAt: new Date(0).toISOString(),
    },
    documentId: `demo_${demoId}`,
    documentTitle: manifest.title,
    snapshotText,
    snapshotHash: "0".repeat(64),
    snapshotIsExact: true,
    audioUrl: `${base}/audio.m4a`,
    marksUrl: `${base}/marks.jsonl`,
    unavailable: null,
    durationMs: manifest.durationMs,
    synthetic: manifest.synthetic,
  });
};

export const ReaderView = ({ source }: { source: ReaderSource }) => {
  const versionId =
    source.kind === "api" ? source.versionId : `demo_${source.demoId}`;
  /**
   * Reading preferences, persisted per device.
   *
   * Device-scoped rather than account-scoped, and unversioned, like the library
   * view mode: how large the text is describes the screen and the eyes in front
   * of it, not the person logged in. §5 lists font 14–28 with 18 the default,
   * a serif choice, three measures, and separate word and sentence toggles.
   */
  /**
   * The owner whose reading position this screen may touch — null on the demo.
   *
   * Not simply `currentUserId()`. The public reader reuses this component, and
   * `currentUserId` reads the session regardless of where the bundle came from:
   * a visitor who also had a workspace session in the same browser had
   * `readalong:progress:<user>:demo_reading-along` written for them, which then
   * appeared in the settings inventory as a recording with a saved position
   * while no such recording existed in their library. D025 keeps identity off
   * the public surface, and this is where that is enforced.
   */
  const userId = source.kind === "api" ? currentUserId() : null;
  /**
   * The saved position **as it was when this screen opened**.
   *
   * Deliberately not a live subscription. It was one, and this component's own
   * ten-second save then fed back into it: eleven seconds into a first listen
   * the reader was told "picked up where you left off — resumed at 0:10", with a
   * button offering to send them back to the start of something they had never
   * left. A notice about a *previous* visit has to be computed from a value that
   * a previous visit wrote.
   *
   * `useState` with a lazy initializer rather than an effect, so there is no
   * `setState` inside `useEffect`, and SSR-guarded because there is no storage
   * on the server. The notice itself is gated on a known duration — see
   * `resumeAt` — which is never true during hydration, so the server's "no
   * notice" and the first client render agree.
   */
  const [savedProgress] = useState(() =>
    typeof window === "undefined" || userId === null
      ? null
      : readProgress(userId, versionId),
  );
  /**
   * Dismissed by "start from the beginning", which is a click rather than a
   * render, so this is the one piece of resume state React owns.
   */
  const [resumeDismissed, setResumeDismissed] = useState(false);
  /** The latest position, for the periodic save. See the effect below. */
  const positionRef = useRef({ positionMs: 0, durationMs: 0 });

  const [showWord, setShowWord] = usePreference(
    "reader-word-highlight",
    WORD_HIGHLIGHT_PARSER,
    serializeBoolean,
  );
  const [showSentence, setShowSentence] = usePreference(
    "reader-sentence-highlight",
    SENTENCE_HIGHLIGHT_PARSER,
    serializeBoolean,
  );
  const [autoFollow, setAutoFollow] = usePreference(
    "reader-auto-follow",
    AUTO_FOLLOW_PARSER,
    serializeBoolean,
  );
  const [fontScale, setFontScale] = usePreference(
    "reader-font-size",
    FONT_SIZE_PARSER,
    serializeOneOf,
  );
  const [measure, setMeasure] = usePreference(
    "reader-measure",
    MEASURE_PARSER,
    serializeOneOf,
  );
  const [serif, setSerif] = usePreference(
    "reader-serif",
    SERIF_PARSER,
    serializeBoolean,
  );

  const bundle = useQuery<ReaderBundle>({
    queryKey: ["reader", source.kind, versionId],
    queryFn: ({ signal }) =>
      source.kind === "api"
        ? apiGet(
            `/api/v1/audio-versions/${source.versionId}/reader`,
            readerBundleSchema,
            { signal },
          )
        : fetchStaticBundle(source.demoId, signal),
  });

  /**
   * The marks file, fetched separately and only when there is one.
   *
   * A second request rather than inlining it in the bundle: it is the largest
   * part by far — 14 kB of JSONL for 94 seconds of speech, and megabytes for a
   * long document — and the text and the chrome should not wait behind it. The
   * reader is usable as a plain player while this is in flight.
   */
  const marksUrl = bundle.data?.marksUrl ?? null;
  const marksText = useQuery<string>({
    queryKey: ["reader-marks", marksUrl],
    enabled: marksUrl !== null,
    queryFn: async ({ signal }) => {
      const response = await fetch(marksUrl!, { signal });
      if (!response.ok)
        throw new Error(`Marks request failed: ${response.status}`);
      return response.text();
    },
  });

  const snapshotText = bundle.data?.snapshotText ?? "";
  const paragraphs = useMemo(
    () => splitParagraphs(snapshotText),
    [snapshotText],
  );

  /**
   * Compiling is the expensive step — a boundary map of four bytes per byte of
   * text, then three typed arrays — so it happens once per (marks, text) pair
   * and never on a render caused by a preference.
   */
  const marks: CompiledMarks | null = useMemo(() => {
    if (marksText.data === undefined || snapshotText === "") return null;
    return compileMarks(marksText.data, snapshotText);
  }, [marksText.data, snapshotText]);

  // Destructured at the call site. Holding the hook's return value as an
  // object and reading `state` in the markup reads, to the React
  // compiler, as reaching into a ref during render — the hook's internals are
  // refs, and it cannot see that `state` is not one of them.
  const {
    attachAudio,
    registerParagraph,
    state,
    seekTo,
    seekToMarkIndex,
    togglePlay,
    setRate,
    nudge,
    stepSentence,
    mediaError,
    followSuspended,
    resumeFollow,
  } = useReaderEngine({
    marks,
    paragraphs,
    showWord,
    showSentence,
    autoFollow,
  });

  /**
   * Stable, so `ReaderDocument`'s `memo` actually holds.
   *
   * It was an inline arrow, freshly allocated on every render — and this
   * component re-renders on every engine publish, which is every word plus every
   * 250 ms. The memo never held, so the whole paragraph list reconciled and
   * every paragraph `ref` re-attached several times a second: exactly the
   * playback-driven document render the Highlight API was chosen to avoid.
   */
  const handleSeekToOffset = useCallback(
    (utf16Index: number) => {
      if (marks === null) return;
      const index = findIndexAtOffset(marks.word, utf16Index);
      if (index >= 0) seekToMarkIndex(index);
    },
    [marks, seekToMarkIndex],
  );

  /**
   * The sentences, sliced out of the snapshot by the compiled marks.
   *
   * Taken from the text rather than from the marks' own `value`, because the
   * indices are what everything else in the reader uses and a subtitle that
   * disagrees with the highlight would be the two halves drifting apart. The
   * marks were already checked against the text when they compiled.
   */
  const sentenceTexts = useMemo(
    () =>
      marks === null
        ? []
        : Array.from({ length: marks.sentence.count }, (_unused, index) =>
            snapshotText.slice(
              marks.sentence.startIndex[index],
              marks.sentence.endIndex[index],
            ),
          ),
    [marks, snapshotText],
  );

  /**
   * Seek to the saved position, once.
   *
   * Gated on the duration being known, because a position is only meaningful
   * against the recording it came from — `resumePosition` refuses one whose
   * stored duration disagrees, which is how a replaced asset stops stranding a
   * reader at a point that no longer exists.
   *
   * The ref makes it once per mount. Without it every publish would re-seek to
   * the saved position and the recording would never get past it.
   */
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || userId === null || state.durationMs === 0)
      return;
    restoredRef.current = true;
    const position = resumePosition(savedProgress, state.durationMs);
    if (position !== null) seekTo(position);
  }, [savedProgress, seekTo, state.durationMs, userId]);

  /**
   * Save periodically and on the events that matter.
   *
   * §5 says "saved periodically and on meaningful events". Periodic alone loses
   * up to the interval when a tab closes; event-only misses the reader who
   * simply stops. `pagehide` rather than `unload`, which does not fire on mobile
   * Safari — the platform this most needs to work on.
   *
   * The position is read from a ref written by the effect below, so this
   * interval is not torn down and rebuilt on every publish.
   */
  useEffect(() => {
    positionRef.current = {
      positionMs: state.currentTimeMs,
      durationMs: state.durationMs,
    };
  }, [state.currentTimeMs, state.durationMs]);

  useEffect(() => {
    if (userId === null) return;
    const save = () => {
      if (positionRef.current.durationMs === 0) return;
      writeProgress(userId, versionId, {
        ...positionRef.current,
        updatedAt: new Date().toISOString(),
      });
    };

    const interval = window.setInterval(save, SAVE_INTERVAL_MS);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
      // On the way out. Today every exit from the reader is a document
      // navigation, so `pagehide` has already fired and this is a second,
      // identical write — but a client-side navigation that stayed inside one
      // layout would fire no `pagehide` at all, and losing a reading position
      // on one is not worth the line saved. No test covers this path, because
      // no route reaches it.
      save();
    };
  }, [userId, versionId]);

  if (bundle.isPending) {
    return (
      <div className="mx-auto max-w-3xl space-y-4" aria-busy>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-64" />
        <span className="sr-only">Opening the recording</span>
      </div>
    );
  }

  if (bundle.isError || bundle.data === undefined) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <h1 className="text-xl font-semibold">Reader</h1>
        <p className="text-muted-foreground text-sm">
          {source.kind === "api"
            ? "This recording could not be opened."
            : "This demo's files could not be loaded. They ship with the site, so this is usually a connection that dropped partway."}
        </p>
        <div className="flex flex-wrap gap-2">
          {/* A retry, because the demo's query does not retry on its own —
              nothing it reads ever changes, so an automatic retry would be
              wrong, and leaving a visitor with no recovery but a manual reload
              would be worse. */}
          <Button size="sm" onClick={() => void bundle.refetch()}>
            Try again
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link href={source.kind === "api" ? "/library" : "/demo"}>
              {source.kind === "api" ? "Back to library" : "All demos"}
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  const data = bundle.data;
  const unavailable = data.unavailable;
  // Derived, not stored: the notice is a function of what was saved, how long
  // the recording is, and whether the reader dismissed it.
  // Gated on a known duration, which `resumePosition` deliberately is not: it
  // accepts any position when the duration is 0 so a slow connection does not
  // lose the resume. That makes it the wrong thing to render from. A version
  // with no audio never reports a duration at all, so the notice used to sit
  // next to "this recording was simulated" offering to restart something that
  // cannot play — and "start from the beginning" was a no-op, because there is
  // no media element to seek.
  const resumeAt =
    state.durationMs === 0
      ? null
      : resumePosition(savedProgress, state.durationMs);

  return (
    <Sheet>
      <div className="mx-auto px-1 pb-40" style={{ maxWidth: `${measure}px` }}>
        {/*
        Sticky, not fixed, and not in the header.

        Downloads and preferences used to be two sections at the foot of the
        page: to change the text size you scrolled past the whole document, and
        to get back you scrolled up again. A trigger in the header would move
        them within one reach of the start and out of reach of everywhere else,
        which is the same fault one screen along. Sticky keeps it one press away
        at any scroll position, and being in flow rather than fixed means it
        cannot land on top of the public demo page's own top bar.
      */}
        <div className="bg-background/95 sticky top-0 z-20 -mx-1 mb-2 flex justify-end px-1 py-2 backdrop-blur">
          <SheetTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label="Downloads and reading preferences"
              title="Downloads and reading preferences"
            >
              <SlidersHorizontal aria-hidden />
            </Button>
          </SheetTrigger>
        </div>

        <header className="mb-6 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">
              {data.documentTitle}
            </h1>
            {data.synthetic ? (
              <Badge variant="outline" className="gap-1 text-[10px]">
                <FlaskConical className="size-3" aria-hidden />
                LOCAL FIXTURE
              </Badge>
            ) : null}
            {data.version.compatibility === "OUTDATED" ? (
              <Badge variant="outline" className="text-[10px]">
                EARLIER TEXT
              </Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs">
            {data.version.voiceId} · {paragraphs.length} paragraphs
            {marks === null ? null : ` · ${marks.word.count} words timed`}
          </p>
          {source.kind === "api" ? (
            <Button size="sm" variant="outline" asChild>
              <Link href={`/documents/${data.documentId}`}>
                Back to the document
              </Link>
            </Button>
          ) : (
            // The demo has no document behind it, and a visitor who is not signed
            // in would land on the access gate for an id no account holds.
            <Button size="sm" variant="outline" asChild>
              <Link href="/demo">All demos</Link>
            </Button>
          )}
        </header>

        {data.synthetic ? (
          <Alert className="mb-6">
            <FlaskConical aria-hidden />
            <AlertTitle>Spoken by a local voice, not the provider</AlertTitle>
            <AlertDescription>
              This is the one recording in the prototype with real matching
              audio. It was produced on a development machine, one word at a
              time, so that every timing in it is <em>measured</em> rather than
              estimated — which is what makes it worth checking the highlighting
              against. It sounds clipped for the same reason.
            </AlertDescription>
          </Alert>
        ) : null}

        {unavailable === null ? null : (
          <Alert className="mb-6">
            <Info aria-hidden />
            <AlertTitle>{UNAVAILABLE_COPY[unavailable].title}</AlertTitle>
            <AlertDescription>
              {UNAVAILABLE_COPY[unavailable].body}
            </AlertDescription>
          </Alert>
        )}

        {data.version.compatibility === "OUTDATED" ? (
          <Alert className="mb-6">
            <Info aria-hidden />
            <AlertTitle>
              {data.snapshotIsExact
                ? "This is the text as it was recorded"
                : "The words below are not the words this recording says"}
            </AlertTitle>
            <AlertDescription>
              {data.snapshotIsExact
                ? "The document has been edited since. You are reading the snapshot this recording was made from, which is the only text it matches — nothing was overwritten."
                : "The document has been edited since it was recorded, and the prototype stores no old snapshots — so this is the document's current text. D011 keeps the real snapshot from M05. Saying so is the point: a reader told this was the recorded text would read a mismatch as broken synchronization."}
            </AlertDescription>
          </Alert>
        ) : null}

        {resumeAt === null || resumeDismissed ? null : (
          <Alert className="mb-6">
            <Info aria-hidden />
            <AlertTitle>Picked up where you left off</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>
                Resumed at {formatClock(resumeAt)}. This is kept on this device
                only — §5 has no cross-device sync, because syncing a playback
                position needs a conflict story for two devices playing at once.
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  seekTo(0);
                  setResumeDismissed(true);
                }}
              >
                Start from the beginning
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {followSuspended && autoFollow ? (
          <Alert className="mb-6">
            <Info aria-hidden />
            <AlertTitle>Scrolling is yours for now</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>
                You scrolled or selected something, so the page has stopped
                following the audio. Seeking anywhere hands it back.
              </span>
              <Button size="sm" variant="outline" onClick={resumeFollow}>
                Follow again
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {mediaError === null ? null : (
          <Alert variant="destructive" className="mb-6">
            <Info aria-hidden />
            <AlertTitle>The audio could not be played</AlertTitle>
            <AlertDescription>{mediaError}</AlertDescription>
          </Alert>
        )}

        <MarkHealth marks={marks} failed={marksText.isError} />

        {supportsHighlights() ? null : (
          // In the body, not in the preferences panel it used to head. It is the
          // answer to "why is nothing being highlighted", and an answer kept
          // behind a button is not an answer.
          <p className="text-muted-foreground mb-6 text-xs">
            This browser cannot paint text highlights, so the words are not
            marked as they are spoken. Playback and seeking are unaffected.
          </p>
        )}

        <ReaderDocument
          paragraphs={paragraphs}
          registerParagraph={registerParagraph}
          onSeekToOffset={handleSeekToOffset}
          fontScale={fontScale}
          serif={serif}
        />

        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
          <SheetHeader className="border-b">
            <SheetTitle className="text-base">
              Downloads and preferences
            </SheetTitle>
            <SheetDescription>
              Preferences apply to every recording on this device and are kept
              between visits.
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-6 p-4">
            <ExportPanel
              title={data.documentTitle}
              languageCode={data.version.languageCode}
              voiceId={data.version.voiceId}
              synthetic={data.synthetic}
              snapshotText={snapshotText}
              audioUrl={data.audioUrl}
              marksUrl={data.marksUrl}
              marks={marks}
              sentenceTexts={sentenceTexts}
              // The asset's own duration, not the media element's. The element's
              // is 0 until `loadedmetadata` and stays 0 when decoding fails, which
              // refused both subtitle formats for "the recording's length is not
              // known" while the API had already returned it — and recorded the
              // browser's rounded figure in the manifest when it did load.
              durationMs={data.durationMs ?? state.durationMs}
              assetBytes={data.version.sizeBytes}
            />

            <Separator />

            <ReaderSettings
              showWord={showWord}
              showSentence={showSentence}
              autoFollow={autoFollow}
              fontScale={fontScale}
              measure={measure}
              serif={serif}
              onShowWord={setShowWord}
              onShowSentence={setShowSentence}
              onAutoFollow={(next) => {
                setAutoFollow(next);
                // Ticking it back on is the reader asking for following to work,
                // which is the same statement a jump makes. Without this, a
                // suspension from before it was switched off came back with it and
                // the feature returned already broken.
                if (next) resumeFollow();
              }}
              onFontScale={setFontScale}
              onMeasure={setMeasure}
              onSerif={setSerif}
            />
          </div>
        </SheetContent>

        {data.audioUrl === null ? null : (
          /*
          No <track>. The subtitles this product exports are sentence timings
          estimated from word starts, and §6 is explicit that they are "not
          professionally timed closed captions" — shipping them as a caption
          track would claim otherwise.
        */
          <audio
            ref={attachAudio}
            src={data.audioUrl}
            preload="metadata"
            data-testid="reader-audio"
          />
        )}

        {/*
        Rendered even with no audio, inert. Every reader is the same page: the
        simulated one used to stop above the `pb-40` left for the bar, which
        read as a layout fault rather than as the stated absence of a recording.
        Every control guards against a missing element anyway, so nothing here
        depends on the disabling to stay safe.
      */}
        <ReaderPlayer
          state={state}
          sentenceCount={marks?.sentence.count ?? 0}
          onTogglePlay={togglePlay}
          onSeek={seekTo}
          onNudge={nudge}
          onSentenceStep={stepSentence}
          onRate={setRate}
          disabled={data.audioUrl === null}
        />
      </div>
    </Sheet>
  );
};

/**
 * What the marks file cost to read.
 *
 * Shown rather than swallowed. §5 degrades a bad mark rather than the recording,
 * which means a file can be partly usable — and a reader who sees the highlight
 * skip a word deserves to know the file said so, instead of concluding the
 * engine is broken.
 */
const MarkHealth = ({
  marks,
  failed,
}: {
  marks: CompiledMarks | null;
  failed: boolean;
}) => {
  if (failed) {
    return (
      <Alert className="mb-6">
        <Info aria-hidden />
        <AlertTitle>Timing data could not be loaded</AlertTitle>
        <AlertDescription>
          The audio still plays. Without the timings there is nothing to
          highlight, which §5 calls degrading to audio-only — the alternative is
          highlighting by guesswork.
        </AlertDescription>
      </Alert>
    );
  }

  if (marks === null) return null;
  const dropped = Object.values(marks.rejections).reduce(
    (total, count) => total + count,
    0,
  );
  if (dropped === 0) return null;

  return (
    <Alert className="mb-6">
      <Info aria-hidden />
      <AlertTitle>
        {dropped} timing {dropped === 1 ? "mark was" : "marks were"} unusable
      </AlertTitle>
      <AlertDescription>
        They were dropped rather than guessed at, so the highlight will stay on
        the previous word across those moments.{" "}
        {marks.rejections.TEXT_MISMATCH > 0
          ? "Some named text this recording does not contain, which means they describe a different snapshot."
          : null}
      </AlertDescription>
    </Alert>
  );
};

const ReaderSettings = ({
  showWord,
  showSentence,
  autoFollow,
  fontScale,
  measure,
  serif,
  onShowWord,
  onShowSentence,
  onAutoFollow,
  onFontScale,
  onMeasure,
  onSerif,
}: {
  showWord: boolean;
  showSentence: boolean;
  autoFollow: boolean;
  fontScale: number;
  measure: number;
  serif: boolean;
  onShowWord: (next: boolean) => void;
  onShowSentence: (next: boolean) => void;
  onAutoFollow: (next: boolean) => void;
  onFontScale: (next: number) => void;
  onMeasure: (next: number) => void;
  onSerif: (next: boolean) => void;
}) => (
  // No frame of its own: it lives in a panel, which is the frame. The
  // "this browser cannot paint highlights" notice that used to open this
  // section is in the page body now — a caveat explaining why nothing is marked
  // is worthless behind a button nobody has pressed.
  <section className="space-y-3">
    <h2 className="text-sm font-semibold">Reading preferences</h2>

    <div className="flex flex-wrap items-center gap-4">
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="cursor-pointer"
          checked={showWord}
          onChange={(event) => onShowWord(event.target.checked)}
        />
        Highlight the word
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="cursor-pointer"
          checked={showSentence}
          onChange={(event) => onShowSentence(event.target.checked)}
        />
        Highlight the sentence
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="cursor-pointer"
          checked={autoFollow}
          onChange={(event) => onAutoFollow(event.target.checked)}
        />
        Scroll to keep up
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="cursor-pointer"
          checked={serif}
          onChange={(event) => onSerif(event.target.checked)}
        />
        Serif
      </label>
    </div>

    <div className="flex flex-wrap items-center gap-4">
      <div className="flex items-center gap-2">
        <Label htmlFor="reader-size" className="text-xs">
          Text size
        </Label>
        <select
          id="reader-size"
          value={fontScale}
          onChange={(event) => onFontScale(Number(event.target.value))}
          className="border-input bg-background h-8 cursor-pointer rounded-md border px-2 text-xs"
        >
          {FONT_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}px
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-2">
        <Label htmlFor="reader-measure" className="text-xs">
          Line length
        </Label>
        <select
          id="reader-measure"
          value={measure}
          onChange={(event) => onMeasure(Number(event.target.value))}
          className="border-input bg-background h-8 cursor-pointer rounded-md border px-2 text-xs"
        >
          {MEASURES.map((width) => (
            <option key={width} value={width}>
              {width === 560 ? "Narrow" : width === 720 ? "Normal" : "Wide"}
            </option>
          ))}
        </select>
      </div>
    </div>
  </section>
);
