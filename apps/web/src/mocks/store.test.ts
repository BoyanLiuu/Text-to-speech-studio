import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_KEY, preferenceKey, progressKey } from "./keys";
import {
  STORE_VERSION,
  countStoredKeys,
  discardStaleVersions,
  readCollection,
  resetStore,
  storeKey,
  writeCollection,
} from "./store";

const ALICE = "user_mock_alice";
const BOB = "user_mock_bob";

afterEach(() => {
  // Restore BEFORE clearing. One of the tests below mocks the
  // `window.localStorage` getter itself to throw, so clearing first throws out
  // of the hook and leaks the mock into every later test in the file.
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("account scoping", () => {
  it("does not return one owner's records to another", () => {
    // The bug: a single `documents` key shared by every account, so switching
    // identity shows the previous user's library. Ownership is the one property
    // phase 1 has to prototype honestly, because from M05 a real database
    // enforces it and a mock that cheated here would have hidden the design.
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    expect(readCollection(BOB, "documents", [])).toEqual([]);
    expect(readCollection(ALICE, "documents", [])).toEqual([
      { id: "doc_alice" },
    ]);
  });

  it("scopes a reset to one owner", () => {
    // The bug: the settings screen's "reset my local data" clearing every
    // account, so resetting one identity silently destroys the other's
    // fixtures — and the reviewer blames the app, not the reset.
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);
    writeCollection(BOB, "documents", [{ id: "doc_bob" }]);

    const removed = resetStore(ALICE);

    expect(removed).toBe(1);
    expect(readCollection(ALICE, "documents", [])).toEqual([]);
    expect(readCollection(BOB, "documents", [])).toEqual([{ id: "doc_bob" }]);
  });

  it("clears every owner when no owner is given", () => {
    // The scenario reset in the sidebar, which is deliberately broader than the
    // per-account one above.
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);
    writeCollection(BOB, "documents", [{ id: "doc_bob" }]);

    expect(resetStore()).toBe(2);
    expect(countStoredKeys()).toBe(0);
  });

  it("does not sign the user out", () => {
    // The bug: the reset swept the whole `readalong:` prefix, which includes
    // the session key that `session.ts` keeps deliberately outside the
    // account-scoped keys. "Reset all local data" therefore signed the user
    // out, and the reload that follows dropped them on "Sign in to continue"
    // instead of showing them refreshed fixtures — a reset that reads as a
    // crash.
    window.localStorage.setItem(SESSION_KEY, "boyan");
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    resetStore();

    expect(window.localStorage.getItem(SESSION_KEY)).toBe("boyan");
  });

  it("keeps the session out of the versioned record namespace", () => {
    // The session holds a bare identity key — there is no shape to migrate — so
    // versioning it bought nothing and cost a sign-out on every
    // `STORE_VERSION` bump. That is the same "reset that reads as a crash"
    // outcome as the test above, reached through the version path instead.
    expect(SESSION_KEY).not.toContain(STORE_VERSION);
    expect(discardStaleVersions()).toBe(0);
  });
});

describe("what the sweeps must not touch", () => {
  it("keeps device preferences through the stale-version sweep", () => {
    // The bug: `readalong:library-view` carried the app prefix but not the
    // record version, so `discardStaleVersions` — which runs on every app start
    // — classified it as stale and deleted it. The library's chosen view
    // reverted to list on every single load, and every future preference would
    // have done the same.
    window.localStorage.setItem(preferenceKey("library-view"), "grid");
    window.localStorage.setItem(`readalong:v0:${ALICE}:documents`, "[]");

    expect(discardStaleVersions()).toBe(1);

    expect(window.localStorage.getItem(preferenceKey("library-view"))).toBe(
      "grid",
    );
  });

  it("keeps device preferences through a full reset", () => {
    // A preference describes the browser, not the account, so clearing an
    // account's data should not rearrange the furniture.
    window.localStorage.setItem(preferenceKey("library-view"), "grid");
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    resetStore();

    expect(window.localStorage.getItem(preferenceKey("library-view"))).toBe(
      "grid",
    );
    expect(readCollection(ALICE, "documents", [])).toEqual([]);
  });
});

describe("versioning", () => {
  it("ignores a record written by an older store version", () => {
    // The bug: last week's shape deserializing into this week's type. It does
    // not fail here — it fails three layers up, in a component reading a field
    // that no longer exists, and the stack trace points at the component.
    window.localStorage.setItem(
      `readalong:v0:${ALICE}:documents`,
      JSON.stringify([{ legacyField: true }]),
    );

    expect(readCollection(ALICE, "documents", [])).toEqual([]);
  });

  it("discards stale-version keys and keeps current-version ones", () => {
    window.localStorage.setItem(`readalong:v0:${ALICE}:documents`, "[]");
    writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    expect(discardStaleVersions()).toBe(1);
    expect(window.localStorage.getItem(`readalong:v0:${ALICE}:documents`)).toBe(
      null,
    );
    expect(readCollection(ALICE, "documents", [])).toEqual([
      { id: "doc_alice" },
    ]);
  });

  it("puts the version and the owner in the key", () => {
    expect(storeKey(ALICE, "documents")).toBe(
      `readalong:${STORE_VERSION}:${ALICE}:documents`,
    );
  });
});

describe("hostile storage", () => {
  /**
   * The memory fallback is a module-level latch — once storage has refused
   * once, the module stops trying for the lifetime of the page. That is correct
   * at runtime and contagious in tests, so each of these gets its own instance
   * of the module rather than inheriting a latch the previous test flipped.
   */
  const freshStore = async () => {
    vi.resetModules();
    return import("./store");
  };

  it("returns the fallback when reading throws", async () => {
    // The bug: Safari and Firefox private windows throw from `getItem`, and an
    // unguarded read takes down the whole prototype on the device most likely
    // to be used for reviewing it — a phone.
    const store = await freshStore();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(
      store.readCollection(ALICE, "documents", [{ id: "fallback" }]),
    ).toEqual([{ id: "fallback" }]);
  });

  it("keeps serving a collection whose write localStorage refused", async () => {
    // The bug a boolean return value could not prevent: `writeCollection`
    // reported `false`, every caller ignored it, and the seed silently never
    // landed — so a private window showed an empty library with no error at
    // all. That is strictly worse than losing persistence, because nothing on
    // screen says anything is wrong. Degrading to memory keeps the prototype
    // usable and only loses data across a reload.
    const store = await freshStore();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    store.writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    expect(store.readCollection(ALICE, "documents", [])).toEqual([
      { id: "doc_alice" },
    ]);
    expect(store.isUsingMemoryFallback()).toBe(true);
  });

  it("carries already-persisted data into the memory fallback", async () => {
    // The bug the first fix introduced. Latching to memory made every
    // *previously persisted* key unreachable, not just the failed one: reads
    // stopped consulting `localStorage`, so one quota-exceeded write to `jobs`
    // made the user's saved `documents` return empty, the `seeded` sentinel
    // vanished, and the repository re-seeded fixtures over real work — while
    // the real records sat in `localStorage`, untouched. Not "loses
    // persistence across a reload": wipes visible state mid-session.
    const store = await freshStore();
    store.writeCollection(ALICE, "documents", [{ id: "real_doc" }]);

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    store.writeCollection(ALICE, "jobs", [{ id: "job_1" }]);

    expect(store.readCollection(ALICE, "documents", [])).toEqual([
      { id: "real_doc" },
    ]);
    expect(store.readCollection(ALICE, "jobs", [])).toEqual([{ id: "job_1" }]);
  });

  it("admits it is on memory when storage is disabled outright", async () => {
    // The bug: `localStorage` disabled by browser policy throws from the
    // property getter, which was caught and reported as "no storage" — so reads
    // and writes quietly used memory while `isUsingMemoryFallback()` returned
    // `false`. The settings screen would have told the user their data was
    // persisting on the one device where it was not.
    const store = await freshStore();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    store.writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    expect(store.readCollection(ALICE, "documents", [])).toEqual([
      { id: "doc_alice" },
    ]);
    expect(store.isUsingMemoryFallback()).toBe(true);
  });

  it("still scopes by owner in the memory fallback", async () => {
    // Falling back must not quietly drop the one property the store exists for.
    const store = await freshStore();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    store.writeCollection(ALICE, "documents", [{ id: "doc_alice" }]);

    expect(store.readCollection(BOB, "documents", [])).toEqual([]);
  });

  it("treats a corrupt value as no value", () => {
    // The bug: `JSON.parse` throwing on a truncated write, or a stored object
    // being handed back where an array was promised.
    window.localStorage.setItem(storeKey(ALICE, "documents"), "{not json");
    expect(readCollection(ALICE, "documents", [])).toEqual([]);

    window.localStorage.setItem(storeKey(ALICE, "documents"), '{"id":"doc"}');
    expect(readCollection(ALICE, "documents", [])).toEqual([]);
  });
});

describe("resetStore and reading positions", () => {
  beforeEach(() => window.localStorage.clear());

  it("removes reading positions, which the stale sweep deliberately keeps", () => {
    // `isOwnedKey` excludes the progress prefix so a record-version bump does
    // not throw away where someone had got to. `resetStore` filtered the same
    // list, so "Reset all local data" quietly left every position behind — one
    // predicate answering two different questions.
    window.localStorage.setItem(
      progressKey("user_mock_boyan", "ver_reading_along"),
      JSON.stringify({
        positionMs: 40_000,
        durationMs: 94_105,
        updatedAt: "x",
      }),
    );
    window.localStorage.setItem(storeKey("user_mock_boyan", "documents"), "[]");

    expect(resetStore()).toBe(2);
    expect(
      window.localStorage.getItem(
        progressKey("user_mock_boyan", "ver_reading_along"),
      ),
    ).toBeNull();
  });

  it("removes only the named account's positions", () => {
    const mine = progressKey("user_mock_boyan", "ver_reading_along");
    const theirs = progressKey("user_mock_dana", "ver_reading_along");
    const value = JSON.stringify({
      positionMs: 40_000,
      durationMs: 94_105,
      updatedAt: "x",
    });
    window.localStorage.setItem(mine, value);
    window.localStorage.setItem(theirs, value);

    resetStore("user_mock_boyan");

    expect(window.localStorage.getItem(mine)).toBeNull();
    expect(window.localStorage.getItem(theirs)).toBe(value);
  });

  it("counts what it would remove, positions included", () => {
    // The settings screen asks this before offering the reset. Answering
    // "nothing to reset" and then removing something is the disagreement this
    // project keeps finding in different places.
    window.localStorage.setItem(
      progressKey("user_mock_boyan", "ver_reading_along"),
      JSON.stringify({
        positionMs: 40_000,
        durationMs: 94_105,
        updatedAt: "x",
      }),
    );
    expect(countStoredKeys()).toBe(1);
  });

  it("leaves device preferences alone", () => {
    window.localStorage.setItem(preferenceKey("library-view"), "grid");
    resetStore();
    expect(window.localStorage.getItem(preferenceKey("library-view"))).toBe(
      "grid",
    );
  });
});
