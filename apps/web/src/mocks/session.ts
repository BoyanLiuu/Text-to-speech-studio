import { assertMockApiEnabled } from "./enabled";
import {
  DEFAULT_IDENTITY_KEY,
  isMockIdentityKey,
  type MockIdentityKey,
} from "./identities";
import { SESSION_KEY } from "./keys";

/**
 * Which mock identity is currently signed in. Kept outside the account-scoped
 * store in `store.ts` for the obvious reason: that store keys everything by
 * user, and this is the value that decides who the user is.
 *
 * Both the MSW handlers and the UI read it, which is why it lives in a module
 * of its own rather than in a React store — a handler runs in the service
 * worker's fetch path and has no access to component state.
 *
 * The key itself is in `./keys`, unversioned and shared, so that nothing has to
 * reconstruct it. See that file for why versioning it was a bug.
 */

/** Fires on sign-in, sign-out and identity switch, in this tab. */
const SESSION_EVENT = "readalong:session-change";

export const activeIdentityKey = (): MockIdentityKey | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return isMockIdentityKey(raw) ? raw : null;
  } catch {
    return null;
  }
};

export const signIn = (key: MockIdentityKey = DEFAULT_IDENTITY_KEY): void => {
  // The second place a mock can grant something. Writing a session IS the
  // grant, so the guard belongs here and not only in the worker's startup.
  assertMockApiEnabled("Mock sign-in");

  try {
    window.localStorage.setItem(SESSION_KEY, key);
  } catch {
    /* private browsing: the session simply will not persist a reload */
  }
  window.dispatchEvent(new Event(SESSION_EVENT));
};

export const signOut = (): void => {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing to remove */
  }
  window.dispatchEvent(new Event(SESSION_EVENT));
};

/**
 * Subscribe to identity changes. `storage` covers other tabs, the custom event
 * covers this one — `storage` does not fire in the tab that wrote the value,
 * which is the tab the user is looking at.
 */
export const subscribeToSession = (onChange: () => void): (() => void) => {
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SESSION_KEY) onChange();
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(SESSION_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(SESSION_EVENT, onChange);
  };
};
