import { storeKey } from "@/mocks/keys";

/**
 * The editor's local draft — what you typed, kept across a reload.
 *
 * Deliberately **not** a database write per keystroke (D018, and
 * FEATURE_ARCHITECTURE.md §2: "local debounced draft recovery only, no DB write
 * per keypress"). Saving a document is an explicit act; this only exists so
 * that closing a tab mid-paragraph does not lose it.
 *
 * Three properties:
 *
 *  1. **Account-scoped**, through the same key scheme as every other record, so
 *     a draft cannot surface under another identity.
 *  2. **One draft**, not a history. Recovering "a draft" is useful; choosing
 *     between seven of them is a feature nobody asked for.
 *  3. **Cleared on save.** A draft that survives the document it became is a
 *     draft that will be offered back later and overwrite newer text.
 *
 * It intentionally does not go through `mocks/store.ts`: that module holds
 * *records the mock API serves*, and this is local editor state the API never
 * sees. It reuses only the key scheme, so a reset still clears it.
 */

const COLLECTION = "editor-draft";

export type EditorDraft = {
  title: string;
  text: string;
  /** When it was last written, so the restore prompt can say how old it is. */
  savedAt: string;
};

const isDraft = (value: unknown): value is EditorDraft => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.title === "string" &&
    typeof candidate.text === "string" &&
    typeof candidate.savedAt === "string"
  );
};

export const readDraft = (userId: string): EditorDraft | null => {
  try {
    const raw = window.localStorage.getItem(storeKey(userId, COLLECTION));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    // Validated rather than cast. A draft written by an earlier shape would
    // otherwise restore `undefined` into the textarea, which React renders as
    // an uncontrolled input and then warns about somewhere unrelated.
    return isDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const writeDraft = (
  userId: string,
  draft: Omit<EditorDraft, "savedAt">,
): void => {
  try {
    window.localStorage.setItem(
      storeKey(userId, COLLECTION),
      JSON.stringify({ ...draft, savedAt: new Date().toISOString() }),
    );
  } catch {
    // Quota or a private window. A lost draft is a nuisance; an exception out
    // of a keystroke handler would take the editor down mid-sentence.
  }
};

export const clearDraft = (userId: string): void => {
  try {
    window.localStorage.removeItem(storeKey(userId, COLLECTION));
  } catch {
    /* nothing to remove */
  }
};

/** Whether a draft holds anything worth offering back. */
export const draftHasContent = (draft: EditorDraft): boolean =>
  draft.title.trim().length > 0 || draft.text.trim().length > 0;
