import {
  KEY_PREFIX,
  PREFERENCE_PREFIX,
  PROGRESS_PREFIX,
  SESSION_KEY,
  STORE_VERSION,
  storeKey,
} from "./keys";

/**
 * The mock persistence layer: versioned, account-scoped records behind a
 * synchronous repository the MSW handlers call.
 *
 * Four properties the handlers depend on, each of which has bitten a project in
 * this workspace before:
 *
 *  1. **Versioned keys.** The record shape will change every milestone of
 *     phase 1. A stored blob from last week must not deserialize into this
 *     week's type and fail somewhere far away — so the version is in the key,
 *     and an unknown version is discarded rather than migrated blindly.
 *  2. **Account scoping.** Every key carries the owner. Switching identity
 *     cannot reveal the other user's documents, because it is not reading the
 *     same key, and that is the only honest way to prototype ownership before
 *     a database enforces it.
 *  3. **Every access is wrapped.** `localStorage` throws in private browsing
 *     and when the quota is exceeded.
 *  4. **A refused write does not empty the app.** When storage becomes
 *     unavailable the module migrates to an in-memory map for the lifetime of
 *     the page. Returning `false` from a write and leaving it at that produced
 *     the worst outcome available: the seed silently failed, every list came
 *     back empty, and the reviewer saw a blank prototype with no error — on a
 *     phone, the device most likely to be reviewing it.
 *
 * Property 4 is where the care is. See `migrateToMemory` below: the fallback
 * has to carry the existing data across, or a single refused write on one
 * collection makes every *other* collection unreadable and the repository
 * re-seeds fixtures over the user's work mid-session.
 *
 * Audio and speech-mark fixtures are NOT here — they are static files under
 * `public/`. FEATURE_ARCHITECTURE.md §1 keeps large assets out of the store.
 */

export { STORE_VERSION, storeKey };

/**
 * Matches a *record* key this module owns, at any version, for any user.
 *
 * Two things carrying the `readalong:` prefix are deliberately not records and
 * must survive both the stale sweep and a reset: the session, which decides who
 * the user is, and device preferences, which describe the browser rather than
 * the account. Treating a preference as a record deleted the library's chosen
 * view on every app start.
 */
const isOwnedKey = (key: string): boolean =>
  key.startsWith(`${KEY_PREFIX}:`) &&
  key !== SESSION_KEY &&
  !key.startsWith(PREFERENCE_PREFIX) &&
  // Reading positions are exempt for the same reason preferences are: the sweep
  // deletes every `readalong:` key not carrying the current record version, and
  // a version bump must not throw away where someone had got to in a recording.
  !key.startsWith(PROGRESS_PREFIX);

/** Matches a record key belonging to a version other than the current one. */
const isStaleKey = (key: string): boolean =>
  isOwnedKey(key) && !key.startsWith(`${KEY_PREFIX}:${STORE_VERSION}:`);

/* ------------------------------------------------------------- the backing */

const memory = new Map<string, string>();
let usingMemory = false;

/**
 * True once this page is running on memory rather than `localStorage`, for any
 * reason — refused write, refused read, or storage disabled outright. The
 * settings screen surfaces it, so it must not under-report: a user told their
 * data is persisting, on the one device where it is not, has been actively
 * misled.
 */
export const isUsingMemoryFallback = (): boolean => usingMemory;

/**
 * `localStorage`, or `null` with the reason.
 *
 * `unavailable` and `absent` are different and were previously conflated.
 * Storage disabled by browser policy throws from the `window.localStorage`
 * getter itself, which means the module is on memory and has to say so.
 * Server-side rendering simply has no window, which is not a fallback at all —
 * latching there would make every server render claim the user's data is not
 * persisting.
 */
const localStore = ():
  | { state: "ok"; store: Storage }
  | { state: "unavailable" }
  | { state: "absent" } => {
  if (typeof window === "undefined") return { state: "absent" };
  try {
    return { state: "ok", store: window.localStorage };
  } catch {
    return { state: "unavailable" };
  }
};

/**
 * Switch to memory, carrying everything already persisted across first.
 *
 * Without the copy, one quota-exceeded write to `jobs` made the previously
 * saved `documents` unreadable — `readRaw` stops consulting `localStorage`
 * once latched, so every read returned `null` from an empty map, the `seeded`
 * sentinel vanished, and the repository re-seeded fixtures *over the user's
 * work* while their real records were still sitting in `localStorage`
 * untouched. The header comment claimed this only lost persistence across a
 * reload; it wiped visible state mid-session.
 */
const migrateToMemory = (): void => {
  if (usingMemory) return;
  usingMemory = true;

  const result = localStore();
  if (result.state !== "ok") return;

  try {
    const { store } = result;
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      // Only copy what is not already in memory: an in-flight write that
      // triggered this migration is newer than whatever storage still holds.
      if (key !== null && isOwnedKey(key) && !memory.has(key)) {
        const value = store.getItem(key);
        if (value !== null) memory.set(key, value);
      }
    }
  } catch {
    // Storage went away entirely mid-copy. Memory holds whatever arrived.
  }
};

const readRaw = (key: string): string | null => {
  if (!usingMemory) {
    const result = localStore();
    if (result.state === "ok") {
      try {
        return result.store.getItem(key);
      } catch {
        migrateToMemory();
      }
    } else if (result.state === "unavailable") {
      migrateToMemory();
    }
  }
  return memory.get(key) ?? null;
};

const writeRaw = (key: string, value: string): void => {
  if (!usingMemory) {
    const result = localStore();
    if (result.state === "ok") {
      try {
        result.store.setItem(key, value);
        return;
      } catch {
        // Quota exceeded, or a private window that refuses writes. Seed memory
        // with this write before migrating, so the copy below does not
        // overwrite it with the stale stored value.
        memory.set(key, value);
        migrateToMemory();
        return;
      }
    }
    if (result.state === "unavailable") migrateToMemory();
  }
  memory.set(key, value);
};

const removeRaw = (key: string): void => {
  const result = localStore();
  if (result.state === "ok") {
    try {
      result.store.removeItem(key);
    } catch {
      migrateToMemory();
    }
  } else if (result.state === "unavailable") {
    migrateToMemory();
  }
  memory.delete(key);
};

const ownedKeys = (): string[] => {
  const keys = new Set<string>();

  const result = localStore();
  if (result.state === "ok") {
    try {
      const { store } = result;
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key !== null && isOwnedKey(key)) keys.add(key);
      }
    } catch {
      migrateToMemory();
    }
  } else if (result.state === "unavailable") {
    migrateToMemory();
  }

  memory.forEach((_value, key) => {
    if (isOwnedKey(key)) keys.add(key);
  });

  return [...keys];
};

/* --------------------------------------------------------------- the store */

/**
 * Read a collection for one owner. Returns `fallback` when the key is absent,
 * unparseable, or not an array — a corrupt value is treated as no value, never
 * surfaced as a type error three layers up.
 */
export const readCollection = <T>(
  userId: string,
  collection: string,
  fallback: T[],
): T[] => {
  const raw = readRaw(storeKey(userId, collection));
  if (raw === null) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
};

export const writeCollection = <T>(
  userId: string,
  collection: string,
  items: T[],
): void => {
  writeRaw(storeKey(userId, collection), JSON.stringify(items));
};

/**
 * Drop every record key whose version is not the current one. Called once per
 * app load; an old version's data is unreadable by definition, and leaving it
 * behind only consumes the quota the current version needs.
 */
export const discardStaleVersions = (): number => {
  const stale = ownedKeys().filter(isStaleKey);
  stale.forEach(removeRaw);
  return stale.length;
};

/**
 * Delete local records. `userId` scopes the reset to one account, which is what
 * the settings screen offers — FEATURE_ARCHITECTURE.md §7 requires a local
 * reset that does NOT touch the other identity's data or (later) anything in
 * the cloud. Omitting it clears every account, which only the development
 * scenario panel does.
 *
 * Neither form signs the user out: the session is not a record. See
 * `SESSION_KEY` in `./keys`.
 */
export const resetStore = (userId?: string): number => {
  const prefix =
    userId === undefined
      ? `${KEY_PREFIX}:`
      : `${KEY_PREFIX}:${STORE_VERSION}:${userId}:`;
  const doomed = ownedKeys().filter((key) => key.startsWith(prefix));
  doomed.forEach(removeRaw);
  return doomed.length + resetProgressKeys(userId);
};

/**
 * Reading positions, which `ownedKeys` deliberately excludes.
 *
 * The exclusion exists so the stale-version sweep does not eat them, and it
 * quietly exempted them from the reset as well — "Reset all local data" left
 * every reading position behind. Two different questions were being answered by
 * one predicate, which is the same mistake as `isTerminalJobStatus` doing double
 * duty on the jobs screen.
 *
 * Handled here rather than at the call site so a future reset cannot forget it.
 */
const progressKeys = (userId?: string): string[] => {
  const prefix =
    userId === undefined ? PROGRESS_PREFIX : `${PROGRESS_PREFIX}${userId}:`;
  const keys = new Set<string>();
  try {
    const store = localStore();
    if (store.state === "ok") {
      for (let index = 0; index < store.store.length; index += 1) {
        const key = store.store.key(index);
        if (key !== null && key.startsWith(prefix)) keys.add(key);
      }
    }
  } catch {
    /* storage went away mid-scan; whatever was collected still counts */
  }
  memory.forEach((_value, key) => {
    if (key.startsWith(prefix)) keys.add(key);
  });
  return [...keys];
};

const resetProgressKeys = (userId?: string): number => {
  const keys = progressKeys(userId);
  keys.forEach(removeRaw);
  return keys.length;
};

/** Used by the settings screen to say whether a reset would do anything. */
/**
 * How many keys a reset would remove.
 *
 * Must count exactly what `resetStore` deletes, including the reading positions
 * `ownedKeys` excludes — otherwise the settings screen tells a reader whose only
 * local data is where they got to that there is nothing to reset, and then the
 * reset removes it. The exclusion exists for the stale-version sweep and for
 * nothing else; every other caller has to add them back.
 */
export const countStoredKeys = (userId?: string): number => {
  const prefix =
    userId === undefined
      ? `${KEY_PREFIX}:`
      : `${KEY_PREFIX}:${STORE_VERSION}:${userId}:`;
  return (
    ownedKeys().filter((key) => key.startsWith(prefix)).length +
    progressKeys(userId).length
  );
};

/* --------------------------------------------------- targeted local resets */

/**
 * What this device is holding, by family.
 *
 * The settings screen needs to say what a reset would take before offering it.
 * Counting is deliberately per family rather than one total: FEATURE_ARCHITECTURE
 * §7 requires local progress, drafts and preferences to be resettable
 * *independently of cloud content*, and a single number cannot support three
 * separate offers.
 */
export type LocalDataSummary = {
  /**
   * Documents, recordings and jobs — counted as *records*, not as keys.
   *
   * It used to count keys, and the repository stores one key per collection: a
   * reader with one document and a reader with fifty both saw about six, under a
   * hint reading "documents, recordings and jobs". The internal `seeded`
   * sentinel and the idempotency replays were in that figure too. On a screen
   * whose whole purpose is an honest inventory, that number said something
   * untrue.
   */
  readonly records: number;
  /** Whether an editor draft is being held for this account. */
  readonly hasDraft: boolean;
  /** Reading positions, which outlive a record-version bump. */
  readonly progressKeys: number;
  /** Device preferences, which are not scoped by account at all. */
  readonly preferenceKeys: number;
  /**
   * True when storage refused and this page is running on memory.
   *
   * Surfaced because a reader told their data is persisting, on the one device
   * where it is not, has been actively misled.
   */
  readonly usingMemory: boolean;
};

const keysWithPrefix = (prefix: string): string[] => {
  const keys = new Set<string>();
  try {
    const store = localStore();
    if (store.state === "ok") {
      for (let index = 0; index < store.store.length; index += 1) {
        const key = store.store.key(index);
        if (key !== null && key.startsWith(prefix)) keys.add(key);
      }
    }
  } catch {
    /* storage went away mid-scan; whatever was collected still counts */
  }
  memory.forEach((_value, key) => {
    if (key.startsWith(prefix)) keys.add(key);
  });
  return [...keys];
};

/** The collections a reader would recognize as their own content. */
const COUNTED_COLLECTIONS = ["documents", "versions", "jobs"] as const;

export const summarizeLocalData = (userId: string): LocalDataSummary => {
  const recordPrefix = `${KEY_PREFIX}:${STORE_VERSION}:${userId}:`;
  const keys = keysWithPrefix(recordPrefix);

  // Summed from the arrays, not from the keys. `texts`, `replays` and the
  // `seeded` sentinel are deliberately not counted: they are bookkeeping, and a
  // reader asked to decide what to reset should not be shown them as content.
  const records = COUNTED_COLLECTIONS.reduce(
    (total, collection) =>
      total + readCollection<unknown>(userId, collection, []).length,
    0,
  );

  return {
    records,
    hasDraft: keys.some((key) => key.endsWith(":editor-draft")),
    progressKeys: keysWithPrefix(`${PROGRESS_PREFIX}${userId}:`).length,
    preferenceKeys: keysWithPrefix(PREFERENCE_PREFIX).length,
    usingMemory: usingMemory || !storageAcceptsWrites(),
  };
};

/**
 * Whether `localStorage` will actually take a write, asked directly.
 *
 * `usingMemory` only becomes true once `store.ts` itself has been refused, and
 * two things bypass it entirely: `use-preference` keeps its own fallback map,
 * and the editor draft writes `localStorage` directly. So on a blocked-storage
 * device the warning could stay hidden while preferences and drafts were
 * quietly not persisting — the exact misleading this screen exists to prevent.
 *
 * A probe rather than a flag, because the honest question is about the device,
 * not about which module happened to be refused first.
 */
const storageAcceptsWrites = (): boolean => {
  const result = localStore();
  if (result.state !== "ok") return false;
  const probe = `${KEY_PREFIX}:probe`;
  try {
    result.store.setItem(probe, "1");
    result.store.removeItem(probe);
    return true;
  } catch {
    return false;
  }
};

/** Forget one account's reading positions, and nothing else. */
export const clearProgress = (userId: string): number => {
  const keys = keysWithPrefix(`${PROGRESS_PREFIX}${userId}:`);
  keys.forEach(removeRaw);
  return keys.length;
};

/** Forget this account's editor draft, leaving every document alone. */
export const clearDraft = (userId: string): number => {
  const keys = keysWithPrefix(
    `${KEY_PREFIX}:${STORE_VERSION}:${userId}:`,
  ).filter((key) => key.endsWith(":editor-draft"));
  keys.forEach(removeRaw);
  return keys.length;
};

/**
 * Forget every device preference.
 *
 * Not scoped by account, because preferences are not: they describe the screen
 * and the eyes in front of it, so clearing them from one account's settings
 * clears them for every identity on this device. The screen says so.
 */
export const clearPreferences = (): number => {
  const keys = keysWithPrefix(PREFERENCE_PREFIX);
  keys.forEach(removeRaw);
  return keys.length;
};
