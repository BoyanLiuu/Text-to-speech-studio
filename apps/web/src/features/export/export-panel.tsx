"use client";

import {
  EXPORT_FORMATS,
  audioExtensionFor,
  buildCues,
  buildManifest,
  exportAvailability,
  safeFilename,
  toSrt,
  toVtt,
  zipContents,
  type ExportFormat,
  type ExportInputs,
} from "@readalong/shared/export";
import { EXPORT_LIMITS } from "@readalong/shared/limits";
import type { CompiledMarks } from "@readalong/shared/reader";
import { Download, Info, Loader2, Package, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  createZipRunner,
  fetchAsset,
  formatBytes,
  handOver,
  type ExportProgress,
  type ZipEntry,
} from "./export-runner";

/**
 * The download controls.
 *
 * Which formats appear is derived from the recording, not listed here — see
 * `exportAvailability`. An unavailable one is shown with its reason rather than
 * hidden, because "why can I not export subtitles" is a question a missing
 * button does not answer, and the answer ("the recording's length is not known")
 * is information about the recording.
 */

const LABELS: Record<ExportFormat, string> = {
  audio: "Audio",
  text: "Text",
  marks: "Timing data",
  srt: "Subtitles (.srt)",
  vtt: "Subtitles (.vtt)",
  zip: "Everything (.zip)",
};

/** Extension for each format. Audio's comes from the asset, not from here. */
const EXTENSIONS: Record<Exclude<ExportFormat, "audio">, string> = {
  text: "txt",
  marks: "jsonl",
  srt: "srt",
  vtt: "vtt",
  zip: "zip",
};

export type ExportPanelProps = {
  readonly title: string;
  readonly languageCode: string;
  readonly voiceId: string;
  readonly synthetic: boolean;
  readonly snapshotText: string;
  readonly audioUrl: string | null;
  readonly marksUrl: string | null;
  readonly marks: CompiledMarks | null;
  readonly sentenceTexts: readonly string[];
  readonly durationMs: number;
  /** The audio asset's recorded size, for the pre-flight warning. */
  readonly assetBytes: number;
};

const IDLE: ExportProgress = {
  stage: "idle",
  fetchedBytes: 0,
  claimedBytes: 0,
  message: null,
};

const ExportPanelInner = ({
  title,
  languageCode,
  voiceId,
  synthetic,
  snapshotText,
  audioUrl,
  marksUrl,
  marks,
  sentenceTexts,
  durationMs,
  assetBytes,
}: ExportPanelProps) => {
  const [progress, setProgress] = useState<ExportProgress>(IDLE);
  const abortRef = useRef<AbortController | null>(null);
  const runnerRef = useRef<ReturnType<typeof createZipRunner> | null>(null);

  /**
   * The audio's real extension. Not a hardcoded `mp3`: the development fixture
   * is AAC in `.m4a`, and a file named for a format it is not stops opening.
   * Resolved through `audioExtensionFor`, which parses the path and allowlists
   * the result rather than splitting the whole URL on dots.
   */
  const audioExtension = audioExtensionFor(audioUrl);

  /**
   * Memoized because both are real work and both feed a `useCallback`.
   *
   * `buildCues` sorts and folds every sentence mark; `inputs` is read by six
   * availability checks per render and by the download callback's dependency
   * list, so a fresh object each time rebuilds that callback on every keystroke
   * elsewhere on the page.
   */
  const cues = useMemo(
    () =>
      buildCues(
        marks === null
          ? []
          : Array.from({ length: marks.sentence.count }, (_unused, index) => ({
              startMs: marks.sentence.timeMs[index],
              text: sentenceTexts[index] ?? "",
            })),
        durationMs,
      ),
    [durationMs, marks, sentenceTexts],
  );

  const inputs: ExportInputs = useMemo(
    () => ({
      capability: "FULL",
      hasAudio: audioUrl !== null,
      sentenceCueCount: cues.cues.length,
      durationMs,
    }),
    [audioUrl, cues.cues.length, durationMs],
  );

  // Everything in flight stops when this screen goes away. Without it a worker
  // keeps deflating into a page nobody is looking at.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      runnerRef.current?.cancel();
    },
    [],
  );

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    runnerRef.current?.cancel();
    setProgress({ ...IDLE, stage: "cancelled" });
  }, []);

  const textBytes = useCallback(
    () => new TextEncoder().encode(snapshotText),
    [snapshotText],
  );

  const download = useCallback(
    async (format: ExportFormat) => {
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        if (format === "text") {
          handOver(
            new Blob([snapshotText], { type: "text/plain;charset=utf-8" }),
            safeFilename(title, "txt"),
          );
          setProgress({ ...IDLE, stage: "done" });
          return;
        }

        if (format === "srt" || format === "vtt") {
          const body = format === "srt" ? toSrt(cues.cues) : toVtt(cues.cues);
          handOver(
            new Blob([body], { type: "text/plain;charset=utf-8" }),
            safeFilename(title, EXTENSIONS[format]),
          );
          setProgress({ ...IDLE, stage: "done" });
          return;
        }

        if (format === "audio" || format === "marks") {
          const url = format === "audio" ? audioUrl : marksUrl;
          if (url === null) return;
          setProgress({ ...IDLE, stage: "fetching" });
          const bytes = await fetchAsset(
            url,
            controller.signal,
            (fetched, claimed) =>
              setProgress({
                stage: "fetching",
                fetchedBytes: fetched,
                claimedBytes: claimed,
                message: null,
              }),
          );
          setProgress((current) => ({ ...current, stage: "handing-over" }));
          handOver(
            new Blob([bytes as BlobPart]),
            safeFilename(
              title,
              format === "audio" ? audioExtension : EXTENSIONS.marks,
            ),
          );
          setProgress({ ...IDLE, stage: "done" });
          return;
        }

        // The archive.
        setProgress({ ...IDLE, stage: "fetching" });
        const entries: ZipEntry[] = [];
        const names: string[] = [];
        let fetched = 0;

        for (const member of zipContents(inputs)) {
          if (member === "audio" && audioUrl !== null) {
            const bytes = await fetchAsset(
              audioUrl,
              controller.signal,
              (soFar, claimed) =>
                setProgress({
                  stage: "fetching",
                  fetchedBytes: fetched + soFar,
                  claimedBytes: claimed,
                  message: null,
                }),
              fetched,
            );
            fetched += bytes.byteLength;
            const name = `audio.${audioExtension}`;
            names.push(name);
            // Already compressed: §6 says STORE. Deflating it would cost seconds
            // and make it marginally larger.
            entries.push({ name, bytes, store: true });
          }
          if (member === "marks" && marksUrl !== null) {
            const bytes = await fetchAsset(
              marksUrl,
              controller.signal,
              () => {},
            );
            fetched += bytes.byteLength;
            names.push("speech-marks.jsonl");
            entries.push({
              name: "speech-marks.jsonl",
              bytes,
              store: false,
            });
          }
          if (member === "text") {
            names.push("document.txt");
            entries.push({
              name: "document.txt",
              bytes: textBytes(),
              store: false,
            });
          }
          if (member === "srt") {
            names.push("subtitles.srt");
            entries.push({
              name: "subtitles.srt",
              bytes: new TextEncoder().encode(toSrt(cues.cues)),
              store: false,
            });
          }
          if (member === "vtt") {
            names.push("subtitles.vtt");
            entries.push({
              name: "subtitles.vtt",
              bytes: new TextEncoder().encode(toVtt(cues.cues)),
              store: false,
            });
          }
        }

        names.push("manifest.json");
        entries.push({
          name: "manifest.json",
          bytes: new TextEncoder().encode(
            `${JSON.stringify(
              buildManifest({
                title,
                languageCode,
                voice: voiceId,
                engine: synthetic ? "macos-say" : "polly-standard",
                durationMs,
                // Every file actually in the archive, including this manifest,
                // so it cannot over-promise.
                files: names,
                synthetic,
                exportedAt: new Date().toISOString(),
              }),
              null,
              2,
            )}\n`,
          ),
          store: false,
        });

        setProgress((current) => ({ ...current, stage: "archiving" }));
        const runner = createZipRunner();
        runnerRef.current = runner;
        const archive = await runner.run(entries);

        setProgress((current) => ({ ...current, stage: "handing-over" }));
        handOver(
          new Blob([archive as BlobPart], { type: "application/zip" }),
          safeFilename(title, "zip"),
        );
        setProgress({ ...IDLE, stage: "done" });
      } catch (error) {
        if (controller.signal.aborted) return;
        setProgress({
          ...IDLE,
          stage: "failed",
          message:
            error instanceof Error
              ? error.message
              : "The export did not finish.",
        });
      }
    },
    [
      audioExtension,
      audioUrl,
      cues.cues,
      durationMs,
      inputs,
      languageCode,
      marksUrl,
      snapshotText,
      synthetic,
      textBytes,
      title,
      voiceId,
    ],
  );

  const busy =
    progress.stage === "fetching" ||
    progress.stage === "archiving" ||
    progress.stage === "handing-over";

  return (
    // No frame of its own: it lives in the reader's options panel, which is the
    // frame.
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">Download</h2>

      <div className="flex flex-wrap gap-2">
        {EXPORT_FORMATS.map((format) => {
          const verdict = exportAvailability(format, inputs);
          return (
            <Button
              key={format}
              size="sm"
              variant={format === "zip" ? "default" : "outline"}
              disabled={!verdict.available || busy}
              title={verdict.reason ?? undefined}
              onClick={() => void download(format)}
            >
              {format === "zip" ? (
                <Package aria-hidden />
              ) : (
                <Download aria-hidden />
              )}
              {LABELS[format]}
            </Button>
          );
        })}
      </div>

      {EXPORT_FORMATS.filter(
        (format) => !exportAvailability(format, inputs).available,
      ).map((format) => (
        <p key={format} className="text-muted-foreground text-xs">
          <strong>{LABELS[format]}:</strong>{" "}
          {exportAvailability(format, inputs).reason}
        </p>
      ))}

      {assetBytes > EXPORT_LIMITS.warnBytes ? (
        <Alert>
          <Info aria-hidden />
          <AlertTitle>This is a large download</AlertTitle>
          <AlertDescription>
            The audio alone is {formatBytes(assetBytes)}. Building an archive
            holds every file in memory and then the finished archive, so the
            peak is roughly twice that — enough to fail on a phone. The
            individual downloads avoid the archive entirely.
          </AlertDescription>
        </Alert>
      ) : null}

      {cues.dropped > 0 ? (
        <p className="text-muted-foreground text-xs">
          {cues.dropped} sentence{" "}
          {cues.dropped === 1 ? "mark has" : "marks have"} no end that could be
          given honestly, so {cues.dropped === 1 ? "it is" : "they are"} left
          out of the subtitles rather than given a guessed one.
        </p>
      ) : null}

      {busy ? (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <span>
            {progress.stage === "fetching"
              ? `Fetching — ${formatBytes(progress.fetchedBytes)}${
                  progress.claimedBytes > 0
                    ? ` of ${formatBytes(progress.claimedBytes)}`
                    : ""
                }`
              : progress.stage === "archiving"
                ? "Building the archive"
                : "Handing it to the browser"}
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            <X aria-hidden />
            Cancel
          </Button>
        </div>
      ) : null}

      {progress.stage === "failed" && progress.message !== null ? (
        <Alert variant="destructive">
          <Info aria-hidden />
          <AlertTitle>That download did not finish</AlertTitle>
          <AlertDescription>{progress.message}</AlertDescription>
        </Alert>
      ) : null}

      {/*
        §6: "Browser handoff is not proof of saved file." Nothing above reports
        success, and this says why rather than leaving the absence to be read as
        an oversight.
      */}
      <p className="text-muted-foreground text-xs">
        Subtitles are estimated from sentence timings, not authored captions.
        Files over {formatBytes(EXPORT_LIMITS.warnBytes)} take a while on a
        phone, and anything past {formatBytes(EXPORT_LIMITS.maxSourceBytes)} is
        refused. Once a download is handed to the browser this page cannot tell
        whether it was saved.
      </p>
    </section>
  );
};

/**
 * Memoized for the same reason `ReaderDocument` is: this sits in a component
 * that republishes on every word and every 250 ms during playback, and six
 * buttons with their icons reconciling several times a second is work nobody
 * asked for.
 */
export const ExportPanel = memo(ExportPanelInner);
ExportPanel.displayName = "ExportPanel";
