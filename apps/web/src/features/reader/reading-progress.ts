import { progressKey } from "@/mocks/keys";

/**
 * Where a reader got to, kept on this device only.
 *
 * FEATURE_ARCHITECTURE.md §5: "Local device progress saved periodically and on
 * meaningful events, scoped by account/version; no cross-device sync." The
 * absence of sync is a decision, not a gap — syncing a playback position needs a
 * conflict story for two devices playing at once, and the honest version of that
 * is a server, which phase 1 does not have.
 *
 * Reads are validated rather than trusted. The value survives record-version
 * bumps by design, so the code reading it is not necessarily the code that wrote
 * it, and a position restored from a stale shape would seek the audio somewhere
 * arbitrary the moment the reader opened.
 */

export type ReadingProgress = {
  /** Milliseconds into the recording. */
  readonly positionMs: number;
  /**
   * The recording's length when the position was taken.
   *
   * Stored so a position can be sanity-checked against the recording it belongs
   * to: a saved position past the end means the two no longer describe the same
   * audio, and seeking there would strand the reader at a point that does not
   * exist.
   */
  readonly durationMs: number;
  readonly updatedAt: string;
};

/**
 * Positions below this are not worth restoring.
 *
 * Opening a recording, hearing two seconds and leaving should not mean the next
 * visit starts two seconds in with a "resumed" notice. The threshold also keeps
 * a stray click from overwriting a real position with nearly zero.
 */
const MINIMUM_MS = 5_000;

/**
 * How close to the end counts as finished.
 *
 * Resuming four seconds before the end is worse than starting over: the reader
 * gets a few words and silence. §5 does not name a figure, so this is a
 * judgement, stated rather than buried.
 */
const FINISHED_WITHIN_MS = 10_000;

const isProgress = (value: unknown): value is ReadingProgress => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.positionMs === "number" &&
    Number.isFinite(record.positionMs) &&
    record.positionMs >= 0 &&
    typeof record.durationMs === "number" &&
    Number.isFinite(record.durationMs) &&
    record.durationMs >= 0 &&
    typeof record.updatedAt === "string"
  );
};

export const readProgress = (
  userId: string,
  versionId: string,
): ReadingProgress | null => {
  try {
    const raw = window.localStorage.getItem(progressKey(userId, versionId));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isProgress(parsed) ? parsed : null;
  } catch {
    // Unparseable, or storage refused the read. Either way there is no position,
    // which is a normal state rather than an error.
    return null;
  }
};

/**
 * Save, or clear when there is nothing worth saving.
 *
 * Returns whether anything was written, so a caller can tell "saved" from
 * "deliberately not saved" instead of inferring it.
 */
export const writeProgress = (
  userId: string,
  versionId: string,
  progress: ReadingProgress,
): boolean => {
  const key = progressKey(userId, versionId);
  try {
    if (
      progress.positionMs < MINIMUM_MS ||
      (progress.durationMs > 0 &&
        progress.durationMs - progress.positionMs < FINISHED_WITHIN_MS)
    ) {
      // Finished, or barely started. Removing rather than storing a position
      // nobody wants restored — a recording played to the end should open at the
      // beginning next time, not four seconds from its end.
      window.localStorage.removeItem(key);
      return false;
    }
    window.localStorage.setItem(key, JSON.stringify(progress));
    return true;
  } catch {
    /* private browsing, or the quota is full; the position will not persist */
    return false;
  }
};

/**
 * A position to resume from, or null.
 *
 * Refuses a position that does not fit the recording in front of it. The stored
 * `durationMs` is the check: if it disagrees with the current one by more than a
 * second the audio has been replaced, and the old position means nothing.
 */
export const resumePosition = (
  progress: ReadingProgress | null,
  durationMs: number,
): number | null => {
  if (progress === null) return null;
  if (progress.positionMs < MINIMUM_MS) return null;
  if (durationMs > 0) {
    if (Math.abs(progress.durationMs - durationMs) > 1_000) return null;
    if (progress.positionMs >= durationMs - FINISHED_WITHIN_MS) return null;
  }
  return progress.positionMs;
};
