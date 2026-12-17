"use client";

import {
  findActiveIndex,
  followDelta,
  type CompiledMarks,
  type Paragraph,
} from "@readalong/shared/reader";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { clearHighlights, paint, resolveRange } from "./highlight-painter";

/**
 * The clock loop: samples the media element and moves the highlights.
 *
 * Three rules from FEATURE_ARCHITECTURE.md §5, and each one is a thing that
 * looks fine and is wrong:
 *
 *  - **`currentTime` is authoritative.** Not a wall-clock accumulator, not a
 *    counter incremented per frame. Either of those drifts from the audio, and
 *    drift in a read-along is the entire failure mode. The loop asks the element
 *    where it is, every frame, and never remembers.
 *  - **The loop runs only while playing and visible.** A paused reader costs
 *    nothing; a hidden tab is throttled by the browser anyway, and continuing to
 *    ask is work nobody can see.
 *  - **React hears about it at ~4 Hz, the document never.** The highlights are
 *    painted imperatively; only the player chrome subscribes, and it does so
 *    through `useSyncExternalStore` so that a time readout re-rendering cannot
 *    drag the paragraphs with it.
 */

export type ReaderState = {
  readonly wordIndex: number;
  readonly sentenceIndex: number;
  readonly currentTimeMs: number;
  readonly durationMs: number;
  readonly playing: boolean;
  readonly rate: number;
};

const INITIAL: ReaderState = {
  wordIndex: -1,
  sentenceIndex: -1,
  currentTimeMs: 0,
  durationMs: 0,
  playing: false,
  rate: 1,
};

/**
 * How far into a sentence "previous" restarts it rather than going back one.
 *
 * Under this, a reader is still at the start and means the sentence before.
 */
const RESTART_WINDOW_MS = 1_000;

/** How often the player chrome is allowed to re-render. §5 says about 4 Hz. */
const PUBLISH_INTERVAL_MS = 250;

export type ReaderEngineOptions = {
  readonly marks: CompiledMarks | null;
  readonly paragraphs: readonly Paragraph[];
  readonly showWord: boolean;
  readonly showSentence: boolean;
  readonly autoFollow: boolean;
};

export type ReaderEngine = {
  /**
   * Attach the `<audio>` element. A callback ref rather than a `RefObject`,
   * because the engine needs to *know* when the element arrives — the listeners
   * and the first sync hang off that moment — and because handing a ref out
   * makes every read of this object look like a ref read to anyone, lint
   * included.
   */
  readonly attachAudio: (element: HTMLAudioElement | null) => void;
  readonly registerParagraph: (
    index: number,
    element: HTMLElement | null,
  ) => void;
  readonly state: ReaderState;
  readonly seekTo: (timeMs: number) => void;
  readonly seekToMarkIndex: (index: number) => void;
  readonly togglePlay: () => void;
  readonly setRate: (rate: number) => void;
  readonly nudge: (deltaMs: number) => void;
  readonly stepSentence: (delta: -1 | 1) => void;
  /** A message when the media element failed, or null. */
  readonly mediaError: string | null;
  /**
   * True while auto-follow is on but held back because the reader scrolled or
   * selected text. Surfaced rather than silent: §5 suspends on manual scroll and
   * resumes on an explicit jump, and a control that has quietly stopped working
   * is worse than one that says why.
   */
  readonly followSuspended: boolean;
  readonly resumeFollow: () => void;
};

export const useReaderEngine = ({
  marks,
  paragraphs,
  showWord,
  showSentence,
  autoFollow,
}: ReaderEngineOptions): ReaderEngine => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Mirrored into state so the listener effect re-runs when the element
  // appears or is replaced, instead of depending on refs being populated before
  // effects — true today, and not a thing to build a media player on.
  const [audioElement, setAudioElement] = useState<HTMLAudioElement | null>(
    null,
  );
  /**
   * Why playback failed, for the UI.
   *
   * The `error` listener used to only stop the loop and drop the event, so a
   * missing asset — or, from M05, a signed URL that has expired — produced a
   * complete player whose Play button did nothing and said nothing. The
   * equivalent marks failure was surfaced properly, which made the gap easy to
   * miss: §5's degradation story simply had no branch for "no audio".
   */
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [followSuspended, setFollowSuspended] = useState(false);
  // Mirrored into a ref so `sync` can read it without being rebuilt when it
  // changes — rebuilding `sync` mid-playback is what used to kill the loop.
  const followSuspendedRef = useRef(false);
  /** The sentence auto-follow last scrolled for. See `previousSentence`. */
  const followedSentenceRef = useRef(-2);
  /**
   * When this code's own scrolling stops counting as its own.
   *
   * A timestamp rather than a boolean: smooth scrolling emits `scroll` events
   * for several hundred milliseconds after the call, and a boolean cleared on
   * the first of them would read the second as the reader taking over.
   */
  const selfScrollRef = useRef({ until: 0 });
  // The listeners are stable by design, so the preference reaches them through a
  // ref rather than through their dependency list.
  const autoFollowRef = useRef(autoFollow);
  const elementsRef = useRef<(HTMLElement | null)[]>([]);
  const frameRef = useRef<number | null>(null);

  // The published snapshot. Held in a ref and replaced wholesale so that
  // `getSnapshot` returns a stable object between publishes — returning a fresh
  // object every call makes `useSyncExternalStore` re-render forever.
  const stateRef = useRef<ReaderState>(INITIAL);
  const listenersRef = useRef(new Set<() => void>());
  const lastPublishRef = useRef(0);
  // Last painted indices, so a frame that changed nothing does no DOM work.
  const paintedRef = useRef({ word: -2, sentence: -2 });

  const subscribe = useCallback((listener: () => void) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);
  const getSnapshot = useCallback(() => stateRef.current, []);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const publish = useCallback((next: Partial<ReaderState>, force: boolean) => {
    const now = performance.now();
    const merged = { ...stateRef.current, ...next };
    const indexMoved =
      merged.wordIndex !== stateRef.current.wordIndex ||
      merged.sentenceIndex !== stateRef.current.sentenceIndex;
    // Throttled, except when something the chrome must not miss changed. A
    // pause that took 250 ms to appear reads as a dropped click.
    if (
      !force &&
      !indexMoved &&
      now - lastPublishRef.current < PUBLISH_INTERVAL_MS
    ) {
      return;
    }
    lastPublishRef.current = now;
    stateRef.current = merged;
    listenersRef.current.forEach((listener) => listener());
  }, []);

  const registerParagraph = useCallback(
    (index: number, element: HTMLElement | null) => {
      elementsRef.current[index] = element;
    },
    [],
  );

  /**
   * Resolve the current moment and paint it.
   *
   * Pulled out of the loop so that seek, rate change, play, pause and
   * visibility can all call it directly — §5 lists exactly those as resync
   * points, and a seek that waits for the next frame shows the old highlight
   * over the new position.
   */
  const sync = useCallback(
    (force = false) => {
      const audio = audioRef.current;
      if (audio === null) return;

      const currentTimeMs = Math.max(0, Math.round(audio.currentTime * 1000));
      // Tracked separately from `paintedRef`, which a forced repaint resets to
      // a sentinel. Reading the sentence from there made ticking a highlight
      // checkbox mid-playback look like a sentence change, and the page jumped.
      const previousSentence = followedSentenceRef.current;
      const wordIndex =
        marks === null ? -1 : findActiveIndex(marks.word, currentTimeMs);
      const sentenceIndex =
        marks === null ? -1 : findActiveIndex(marks.sentence, currentTimeMs);

      if (
        wordIndex !== paintedRef.current.word ||
        sentenceIndex !== paintedRef.current.sentence ||
        force
      ) {
        paintedRef.current = { word: wordIndex, sentence: sentenceIndex };
        paint({
          word:
            showWord && marks !== null && wordIndex >= 0
              ? resolveRange(
                  paragraphs,
                  elementsRef.current,
                  marks.word.startIndex[wordIndex],
                  marks.word.endIndex[wordIndex],
                )
              : null,
          sentence:
            showSentence && marks !== null && sentenceIndex >= 0
              ? resolveRange(
                  paragraphs,
                  elementsRef.current,
                  marks.sentence.startIndex[sentenceIndex],
                  marks.sentence.endIndex[sentenceIndex],
                )
              : null,
        });
      }

      // Keep up, if the reader has not taken over. Only on a *change* of
      // sentence, only while playing, and only when the sentence has left the
      // comfortable band — see `followDelta`. Scrolling while paused is ruled
      // out by §5: a paused reader is reading, and moving the page under them is
      // the opposite of following.
      if (
        autoFollow &&
        !followSuspendedRef.current &&
        sentenceIndex !== previousSentence &&
        sentenceIndex >= 0 &&
        marks !== null &&
        !audio.paused &&
        !audio.ended
      ) {
        const range = resolveRange(
          paragraphs,
          elementsRef.current,
          marks.sentence.startIndex[sentenceIndex],
          marks.sentence.endIndex[sentenceIndex],
        );
        followedSentenceRef.current = sentenceIndex;
        if (range !== null) {
          const delta = followDelta({
            sentenceTop: range.getBoundingClientRect().top,
            viewportHeight: window.innerHeight,
            // Measured rather than assumed: the player's height depends on how
            // its controls wrap, which depends on the viewport.
            bottomInset:
              document
                .querySelector("[data-reader-player]")
                ?.getBoundingClientRect().height ?? 0,
          });
          if (delta !== 0) {
            // Claimed before the call, so the `scroll` events it causes are not
            // mistaken for the reader scrolling.
            selfScrollRef.current = { until: performance.now() + 2_000 };
            window.scrollBy({ top: delta, behavior: "smooth" });
          }
        }
      }

      publish(
        {
          wordIndex,
          sentenceIndex,
          currentTimeMs,
          durationMs: Number.isFinite(audio.duration)
            ? Math.round(audio.duration * 1000)
            : stateRef.current.durationMs,
          playing: !audio.paused && !audio.ended,
          rate: audio.playbackRate,
        },
        force,
      );
    },
    [autoFollow, marks, paragraphs, publish, showSentence, showWord],
  );

  /**
   * The latest `sync`, reachable from callbacks that must not change identity.
   *
   * `sync` is rebuilt whenever the marks, the paragraphs or the highlight
   * toggles change. The listener effect and the loop used to depend on it
   * directly, and its cleanup stopped the loop while the new effect body had no
   * reason to start one — so anything that changed mid-playback killed the
   * animation frame for good. Pressing Play before the marks request resolved
   * did it, which is a flow the code explicitly supports: the highlight froze on
   * one word while the header read "181 words timed".
   */
  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  }, [sync]);

  /**
   * Loop control. Stable, because nothing here closes over `sync`.
   *
   * `step` is named inside its own body so it can reschedule itself; it is
   * declared inside the callback rather than beside it so the name exists before
   * any frame runs.
   */
  const startLoop = useCallback(() => {
    if (frameRef.current !== null) return;
    // A hidden tab is throttled anyway; asking is work nobody can see.
    if (typeof document !== "undefined" && document.hidden) return;
    const step = () => {
      syncRef.current();
      const audio = audioRef.current;
      if (audio !== null && !audio.paused && !audio.ended) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        frameRef.current = null;
      }
    };
    frameRef.current = requestAnimationFrame(step);
  }, []);

  const stopLoop = useCallback(() => {
    if (frameRef.current === null) return;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  /**
   * Whether the scroll now in progress is this code's own.
   *
   * A time window, and deliberately only that. The obvious refinement — end the
   * claim once `scrollY` reaches the position that was asked for — was tried and
   * reverted: a smooth scroll emits further `scroll` events *after* arriving, so
   * clearing the claim on arrival hands the animation's own settle events to the
   * reader-scroll path and suspends follow on a scroll nobody made. There is no
   * reliable signal for "this animation is finished" (`scrollend` is not
   * universal), so the window is the honest mechanism.
   *
   * Two seconds is longer than any scroll this code asks for — the deltas are a
   * fraction of a viewport. The cost is that a reader who scrolls within two
   * seconds of an auto-scroll is ignored once; they scroll again and it takes.
   */
  const isSelfScroll = useCallback(
    (): boolean => performance.now() < selfScrollRef.current.until,
    [],
  );

  const suspendFollow = useCallback(() => {
    // Nothing to suspend while the feature is off. Suspending anyway left a
    // scroll made with "scroll to keep up" unticked waiting to surface the
    // moment it was ticked again — a notice about something the reader did when
    // the feature was not running.
    if (!autoFollowRef.current) return;
    followSuspendedRef.current = true;
    setFollowSuspended(true);
  }, []);

  /**
   * Hand control back.
   *
   * Called on an explicit jump — a seek, a sentence step, a click into the text
   * — because §5 says a jump "explicitly resumes". The reasoning is that those
   * are the moments a reader says where they want to be, which is the same thing
   * auto-follow is for; a scroll is the opposite statement.
   */
  const resumeFollow = useCallback(() => {
    followSuspendedRef.current = false;
    setFollowSuspended(false);
    // Forget which sentence was last scrolled for, so the next sync catches up
    // immediately. Without this, resuming inside the sentence that was active
    // when the reader scrolled away left the page where they had scrolled it
    // until the next sentence boundary — "Follow again" clearing the banner and
    // doing nothing visible.
    //
    // No test isolates this line: arranging for the resume to land inside the
    // sentence that was last followed means winning a race against the audio,
    // and the catch-up test passes either way because playback has moved on by
    // the time it clicks. Kept because the failure it prevents is a control that
    // looks broken, and the line costs nothing.
    followedSentenceRef.current = -2;
  }, []);

  // Keeps the stable listeners in step with the preference. Clearing a
  // suspension when the preference is switched back on is deliberately *not*
  // done here — that is a thing the reader did, so it belongs in the handler
  // that received the click rather than in a reaction to the value changing.
  useEffect(() => {
    autoFollowRef.current = autoFollow;
  }, [autoFollow]);

  const attachAudio = useCallback((element: HTMLAudioElement | null) => {
    audioRef.current = element;
    setAudioElement(element);
  }, []);

  useEffect(() => {
    const audio = audioElement;
    if (audio === null) return;

    const onPlay = () => {
      syncRef.current(true);
      startLoop();
    };
    const onPauseLike = () => {
      stopLoop();
      syncRef.current(true);
    };
    // `seeked` rather than `seeking`: during a seek `currentTime` is already the
    // target but the element has not settled, and painting twice flickers.
    const onSeeked = () => syncRef.current(true);
    const onError = () => {
      stopLoop();
      syncRef.current(true);
      const code = audio.error?.code;
      setMediaError(
        code === MediaError.MEDIA_ERR_NETWORK
          ? "The audio file could not be fetched."
          : code === MediaError.MEDIA_ERR_DECODE
            ? "The audio file was fetched but could not be decoded."
            : code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
              ? "This browser cannot play this audio format."
              : "The audio stopped for an unknown reason.",
      );
    };
    const onLoadStart = () => setMediaError(null);
    /**
     * A scroll this code did not cause means the reader took over.
     *
     * The window listener is passive because §5's "passive event listeners for
     * scroll" applies here as much as anywhere, and nothing in it calls
     * `preventDefault`.
     */
    const onScroll = () => {
      // Claimed scroll, or a scroll that has reached where this code asked for:
      // smooth scrolling emits events for several hundred milliseconds, and a
      // reader scrolling during that window is rare enough to accept against
      // the alternative of suspending on our own movement.
      if (isSelfScroll()) return;
      // Nothing is following yet. A reader who scrolls through a document before
      // pressing Play was being told "the page has stopped following the audio"
      // about audio that had never started, and follow then stayed off for the
      // rest of the session.
      if (audio.paused || audio.ended) return;
      if (!followSuspendedRef.current) suspendFollow();
    };
    /**
     * So does selecting text.
     *
     * A reader who has selected a phrase is copying or re-reading it, and having
     * the page scroll out from under a live selection is how a selection gets
     * lost. §5 lists selection alongside manual scroll for exactly this.
     */
    const onSelectionChange = () => {
      const selection = document.getSelection();
      if (selection === null || selection.isCollapsed) return;
      if (audio.paused || audio.ended) return;
      if (!followSuspendedRef.current) suspendFollow();
    };
    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else {
        syncRef.current(true);
        if (!audio.paused) startLoop();
      }
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("playing", onPlay);
    audio.addEventListener("pause", onPauseLike);
    audio.addEventListener("ended", onPauseLike);
    audio.addEventListener("waiting", onPauseLike);
    audio.addEventListener("error", onError);
    audio.addEventListener("loadstart", onLoadStart);
    audio.addEventListener("seeked", onSeeked);
    audio.addEventListener("ratechange", onSeeked);
    audio.addEventListener("loadedmetadata", onSeeked);
    audio.addEventListener("durationchange", onSeeked);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("playing", onPlay);
      audio.removeEventListener("pause", onPauseLike);
      audio.removeEventListener("ended", onPauseLike);
      audio.removeEventListener("waiting", onPauseLike);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("loadstart", onLoadStart);
      audio.removeEventListener("seeked", onSeeked);
      audio.removeEventListener("ratechange", onSeeked);
      audio.removeEventListener("loadedmetadata", onSeeked);
      audio.removeEventListener("durationchange", onSeeked);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("selectionchange", onSelectionChange);
      stopLoop();
    };
  }, [audioElement, isSelfScroll, startLoop, stopLoop, suspendFollow]);

  /**
   * Repaint when the marks, the layout or the toggles change.
   *
   * `force`, because the indices may be identical while the ranges they resolve
   * to are not — switching a highlight off and on again is exactly that case.
   */
  useEffect(() => {
    paintedRef.current = { word: -2, sentence: -2 };
    sync(true);
    // And keep playing. This effect runs when the marks arrive or a toggle
    // moves, which can happen while the audio is running — the loop must not be
    // left stopped just because the thing it paints changed.
    const audio = audioRef.current;
    if (audio !== null && !audio.paused && !audio.ended) startLoop();
  }, [startLoop, sync]);

  /** On unmount, drop the highlights. They are global to the document. */
  useEffect(() => () => clearHighlights(), []);

  const seekTo = useCallback(
    (timeMs: number) => {
      const audio = audioRef.current;
      if (audio === null) return;
      // §5: "jump explicitly resumes". Every seek goes through here, including
      // the sentence steps and click-to-seek.
      resumeFollow();
      const limit = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      audio.currentTime = Math.min(Math.max(0, timeMs / 1000), limit);
      sync(true);
    },
    [resumeFollow, sync],
  );

  const seekToMarkIndex = useCallback(
    (index: number) => {
      if (marks === null || index < 0 || index >= marks.word.count) return;
      seekTo(marks.word.timeMs[index]);
    },
    [marks, seekTo],
  );

  /**
   * Playback controls, on the engine rather than on the element.
   *
   * The view used to reach through `audioRef` to call `play()` and set
   * `playbackRate`, which put media-element handling in a component whose job is
   * layout — and left two places that had to agree about what "playing" means.
   * The element is an implementation detail of this hook now; only `audioRef`
   * itself crosses the boundary, to be attached.
   */
  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (audio === null) return;
    if (audio.paused) void audio.play();
    else audio.pause();
  }, []);

  const setRate = useCallback((rate: number) => {
    const audio = audioRef.current;
    if (audio !== null) audio.playbackRate = rate;
  }, []);

  const nudge = useCallback(
    (deltaMs: number) => {
      const audio = audioRef.current;
      if (audio === null) return;
      seekTo(Math.round(audio.currentTime * 1000) + deltaMs);
    },
    [seekTo],
  );

  /**
   * Move a whole sentence. Stepping back goes to the *start* of the current
   * sentence when playback is already inside it, which is what a reader who
   * missed a line expects — the previous sentence is a second press.
   */
  const stepSentence = useCallback(
    (delta: -1 | 1) => {
      if (marks === null || marks.sentence.count === 0) return;
      const current = stateRef.current.sentenceIndex;
      if (current < 0) {
        seekTo(marks.sentence.timeMs[0]);
        return;
      }

      // Stepping back restarts the current sentence when playback is already
      // past its opening — the behaviour of every music player's "previous", and
      // what a reader who missed a line means by it. The sentence before is a
      // second press.
      const startedAt = marks.sentence.timeMs[current];
      if (
        delta === -1 &&
        stateRef.current.currentTimeMs - startedAt > RESTART_WINDOW_MS
      ) {
        seekTo(startedAt);
        return;
      }

      const next = Math.min(
        Math.max(0, current + delta),
        marks.sentence.count - 1,
      );
      seekTo(marks.sentence.timeMs[next]);
    },
    [marks, seekTo],
  );

  return {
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
  };
};
