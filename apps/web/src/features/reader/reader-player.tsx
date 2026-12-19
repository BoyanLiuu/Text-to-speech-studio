"use client";

import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { ReaderState } from "./use-reader-engine";

/**
 * The bottom player. Subscribes to the engine's throttled state; the document
 * does not.
 *
 * No progress bar driven by a timer and no invented estimate — the position
 * comes from the media element, which is the only thing that knows it. The bar
 * is a real `input[type=range]` so that it is keyboard-operable and announced,
 * which §5 asks for ("accessible sliders and meaningful status").
 */

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** `m:ss`, from milliseconds. Hours are not in scope for a single recording. */
export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
};

export type ReaderPlayerProps = {
  readonly state: ReaderState;
  readonly onTogglePlay: () => void;
  readonly onSeek: (timeMs: number) => void;
  readonly onNudge: (deltaMs: number) => void;
  readonly onSentenceStep: (delta: -1 | 1) => void;
  readonly onRate: (rate: number) => void;
  readonly sentenceCount: number;
  /**
   * There is nothing to play.
   *
   * A simulated recording has no audio file, and the player used to be left out
   * entirely — so that reader ended mid-page where every other one has a
   * transport, and the `pb-40` reserved for the bar framed an empty strip. The
   * controls are rendered and inert instead: the same page, with the reason
   * stated once at the top rather than by an absence at the bottom.
   */
  readonly disabled?: boolean;
};

export const ReaderPlayer = ({
  state,
  onTogglePlay,
  onSeek,
  onNudge,
  onSentenceStep,
  onRate,
  sentenceCount,
  disabled = false,
}: ReaderPlayerProps) => (
  <div
    // Read by the engine to work out how much of the viewport is readable; see
    // `followDelta`'s `bottomInset`.
    data-reader-player
    // Named rather than left as a row of dead controls: a reader who tabs into
    // this needs the reason, and the notice giving it is far above.
    {...(disabled
      ? {
          role: "group" as const,
          "aria-label": "Playback unavailable: this recording has no audio",
        }
      : {})}
    className="bg-background/95 fixed inset-x-0 bottom-0 border-t backdrop-blur"
    // The safe-area inset the reader layout exists to honour: without it the
    // controls sit under the home indicator on a phone and cannot be pressed.
    style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
  >
    <div className="mx-auto flex max-w-3xl flex-col gap-2 px-4 pt-3 sm:px-6">
      <div className="flex items-center gap-3">
        <span className="text-muted-foreground w-12 text-right font-mono text-xs tabular-nums">
          {formatClock(state.currentTimeMs)}
        </span>
        <input
          type="range"
          aria-label="Position"
          min={0}
          max={Math.max(1, state.durationMs)}
          value={Math.min(state.currentTimeMs, state.durationMs || 1)}
          onChange={(event) => onSeek(Number(event.target.value))}
          disabled={disabled}
          className="accent-primary h-1.5 flex-1 cursor-pointer disabled:cursor-not-allowed"
        />
        <span className="text-muted-foreground w-12 font-mono text-xs tabular-nums">
          {formatClock(state.durationMs)}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onSentenceStep(-1)}
          disabled={disabled || sentenceCount === 0}
          aria-label="Previous sentence"
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onNudge(-10_000)}
          disabled={disabled}
          aria-label="Back ten seconds"
        >
          <RotateCcw />
        </Button>
        <Button
          size="icon"
          onClick={onTogglePlay}
          disabled={disabled}
          aria-label={state.playing ? "Pause" : "Play"}
        >
          {state.playing ? <Pause /> : <Play />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onNudge(10_000)}
          disabled={disabled}
          aria-label="Forward ten seconds"
        >
          <RotateCw />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onSentenceStep(1)}
          disabled={disabled || sentenceCount === 0}
          aria-label="Next sentence"
        >
          <ChevronRight />
        </Button>

        <div className="ml-2 flex items-center gap-1.5">
          <Label htmlFor="reader-rate" className="text-xs">
            Speed
          </Label>
          <select
            id="reader-rate"
            value={state.rate}
            onChange={(event) => onRate(Number(event.target.value))}
            disabled={disabled}
            className="border-input bg-background h-8 cursor-pointer rounded-md border px-2 text-xs disabled:cursor-not-allowed"
          >
            {RATES.map((rate) => (
              <option key={rate} value={rate}>
                {rate}×
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  </div>
);
