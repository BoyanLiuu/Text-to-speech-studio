import { afterEach, describe, expect, it, vi } from "vitest";
import { resetStore, storeKey } from "@/mocks/store";
import {
  clearDraft,
  draftHasContent,
  readDraft,
  writeDraft,
} from "./draft-store";

const ALICE = "user_mock_alice";
const BOB = "user_mock_bob";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("draft isolation", () => {
  it("does not offer one account's draft to another", () => {
    // The bug: a single `editor-draft` key, so switching identity offers back
    // text the other person was writing. Worse than a leaked list, because a
    // draft is unfinished and private by definition.
    writeDraft(ALICE, { title: "Alice's essay", text: "her words" });

    expect(readDraft(BOB)).toBe(null);
    expect(readDraft(ALICE)?.title).toBe("Alice's essay");
  });

  it("is cleared by the account-scoped reset", () => {
    // The draft is local editor state, not a record the API serves, so it does
    // not go through the mock repository. It does share the key scheme — which
    // is the point: "reset my local data" has to reach it, or a discarded
    // draft comes back.
    writeDraft(ALICE, { title: "T", text: "x" });
    writeDraft(BOB, { title: "T", text: "x" });

    resetStore(ALICE);

    expect(readDraft(ALICE)).toBe(null);
    expect(readDraft(BOB)).not.toBe(null);
  });
});

describe("reading a draft back", () => {
  it("round-trips title and text and records when it was saved", () => {
    writeDraft(ALICE, { title: "Meditations", text: "Begin at once" });
    const draft = readDraft(ALICE);

    expect(draft).toMatchObject({
      title: "Meditations",
      text: "Begin at once",
    });
    expect(Date.parse(draft?.savedAt ?? "")).not.toBeNaN();
  });

  it("rejects a draft written by an earlier shape", () => {
    // The bug: restoring `undefined` into the textarea, which flips React from
    // a controlled to an uncontrolled input and then warns from somewhere
    // unrelated to the actual cause.
    window.localStorage.setItem(
      storeKey(ALICE, "editor-draft"),
      JSON.stringify({ body: "old field name" }),
    );

    expect(readDraft(ALICE)).toBe(null);
  });

  it("treats a corrupt value as no draft", () => {
    window.localStorage.setItem(storeKey(ALICE, "editor-draft"), "{not json");
    expect(readDraft(ALICE)).toBe(null);
  });

  it("returns null rather than throwing when storage is unavailable", () => {
    // Private browsing. An exception from a read on mount would take the whole
    // editor down before the person has typed anything.
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(readDraft(ALICE)).toBe(null);
  });

  it("does not throw when a write is refused", () => {
    // This runs from a keystroke handler. A lost draft is a nuisance; an
    // exception out of `onChange` is the editor dying mid-sentence.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    expect(() => writeDraft(ALICE, { title: "T", text: "x" })).not.toThrow();
  });
});

describe("clearing", () => {
  it("removes the draft once it has become a document", () => {
    // The bug: a draft surviving the save. It gets offered back on the next
    // visit and overwrites whatever has been written since — the editor
    // helpfully restoring stale text over new text.
    writeDraft(ALICE, { title: "T", text: "x" });
    clearDraft(ALICE);
    expect(readDraft(ALICE)).toBe(null);
  });
});

describe("draftHasContent", () => {
  it("ignores a draft holding only whitespace", () => {
    // Otherwise every visit to the editor that touched the textarea once offers
    // to restore nothing at all.
    const savedAt = new Date().toISOString();
    expect(draftHasContent({ title: "  ", text: "\n\t ", savedAt })).toBe(
      false,
    );
    expect(draftHasContent({ title: "", text: "real", savedAt })).toBe(true);
    expect(draftHasContent({ title: "real", text: "", savedAt })).toBe(true);
  });
});
