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
import { FlaskConical, Info } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet } from "@/lib/api-client";
import { supportsHighlights } from "./highlight-painter";
import { ReaderDocument } from "./reader-document";
import { ReaderPlayer } from "./reader-player";
import { useReaderEngine } from "./use-reader-engine";

/**
 * The reader: text, audio, and the highlight that ties them together.
 *
 * The text shown is the recording's **snapshot**, never the document's current
 * text. D011: a recording made before an edit stays playable against the words
 * it actually says, and showing today's text beside yesterday's audio is how a
 * reader concludes the synchronization is broken when it is exactly right.
 */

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

export const ReaderView = ({ versionId }: { versionId: string }) => {
  const [showWord, setShowWord] = useState(true);
  const [showSentence, setShowSentence] = useState(true);
  const [fontScale, setFontScale] = useState(18);
  const [serif, setSerif] = useState(false);

  const bundle = useQuery<ReaderBundle>({
    queryKey: ["reader", versionId],
    queryFn: ({ signal }) =>
      apiGet(`/api/v1/audio-versions/${versionId}/reader`, readerBundleSchema, {
        signal,
      }),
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
  } = useReaderEngine({ marks, paragraphs, showWord, showSentence });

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
          This recording could not be opened.
        </p>
        <Button size="sm" variant="outline" asChild>
          <Link href="/app/library">Back to library</Link>
        </Button>
      </div>
    );
  }

  const data = bundle.data;
  const unavailable = data.unavailable;

  return (
    <div className="mx-auto max-w-3xl pb-40">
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
        <Button size="sm" variant="outline" asChild>
          <Link href={`/app/documents/${data.documentId}`}>
            Back to the document
          </Link>
        </Button>
      </header>

      {data.synthetic ? (
        <Alert className="mb-6">
          <FlaskConical aria-hidden />
          <AlertTitle>Spoken by a local voice, not the provider</AlertTitle>
          <AlertDescription>
            This is the one recording in the prototype with real matching audio.
            It was produced on a development machine, one word at a time, so
            that every timing in it is <em>measured</em> rather than estimated —
            which is what makes it worth checking the highlighting against. It
            sounds clipped for the same reason.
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

      <MarkHealth marks={marks} failed={marksText.isError} />

      <ReaderDocument
        paragraphs={paragraphs}
        registerParagraph={registerParagraph}
        onSeekToOffset={(utf16Index) => {
          if (marks === null) return;
          const index = findIndexAtOffset(marks.word, utf16Index);
          if (index >= 0) seekToMarkIndex(index);
        }}
        fontScale={fontScale}
        serif={serif}
      />

      <ReaderSettings
        showWord={showWord}
        showSentence={showSentence}
        fontScale={fontScale}
        serif={serif}
        onShowWord={setShowWord}
        onShowSentence={setShowSentence}
        onFontScale={setFontScale}
        onSerif={setSerif}
        highlightsSupported={supportsHighlights()}
      />

      {data.audioUrl === null ? null : (
        <>
          {/*
            No <track>. The subtitles this product exports are sentence timings
            estimated from word starts, and §6 is explicit that they are "not
            professionally timed closed captions" — shipping them as a caption
            track would claim otherwise.
          */}
          <audio
            ref={attachAudio}
            src={data.audioUrl}
            preload="metadata"
            data-testid="reader-audio"
          />
          <ReaderPlayer
            state={state}
            sentenceCount={marks?.sentence.count ?? 0}
            onTogglePlay={togglePlay}
            onSeek={seekTo}
            onNudge={nudge}
            onSentenceStep={stepSentence}
            onRate={setRate}
          />
        </>
      )}
    </div>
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

const WIDTHS = [14, 18, 22, 28] as const;

const ReaderSettings = ({
  showWord,
  showSentence,
  fontScale,
  serif,
  onShowWord,
  onShowSentence,
  onFontScale,
  onSerif,
  highlightsSupported,
}: {
  showWord: boolean;
  showSentence: boolean;
  fontScale: number;
  serif: boolean;
  onShowWord: (next: boolean) => void;
  onShowSentence: (next: boolean) => void;
  onFontScale: (next: number) => void;
  onSerif: (next: boolean) => void;
  highlightsSupported: boolean;
}) => (
  <section className="mt-10 space-y-3 rounded-md border px-4 py-3">
    <h2 className="text-sm font-semibold">Reading preferences</h2>

    {highlightsSupported ? null : (
      <p className="text-muted-foreground text-xs">
        This browser cannot paint text highlights, so the words are not marked
        as they are spoken. Playback and seeking are unaffected.
      </p>
    )}

    <div className="flex flex-wrap items-center gap-4">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showWord}
          onChange={(event) => onShowWord(event.target.checked)}
        />
        Highlight the word
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={showSentence}
          onChange={(event) => onShowSentence(event.target.checked)}
        />
        Highlight the sentence
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={serif}
          onChange={(event) => onSerif(event.target.checked)}
        />
        Serif
      </label>
    </div>

    <div className="flex items-center gap-2">
      <Label htmlFor="reader-size" className="text-xs">
        Text size
      </Label>
      <select
        id="reader-size"
        value={fontScale}
        onChange={(event) => onFontScale(Number(event.target.value))}
        className="border-input bg-background h-8 rounded-md border px-2 text-xs"
      >
        {WIDTHS.map((size) => (
          <option key={size} value={size}>
            {size}px
          </option>
        ))}
      </select>
    </div>
  </section>
);
