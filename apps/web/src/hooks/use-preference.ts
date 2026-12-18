"use client";

import { useCallback, useSyncExternalStore } from "react";
import { preferenceKey } from "@/mocks/keys";

/**
 * One device preference, read from and written to `localStorage`.
 *
 * This exists because the same thirty lines — read with a try/catch, write with
 * a try/catch, dispatch a custom event because `storage` does not fire in the
 * tab that wrote, subscribe to both — had been copied twice already and the
 * reader needs six more. The sixth copy is where one of them quietly drifts.
 *
 * `useSyncExternalStore` rather than `useState` + `useEffect`: the value lives
 * outside React, two components can show the same preference, and a second tab
 * can change it. Reading it during render from a subscription is what that hook
 * is for, and it also means the server render and the first client render agree
 * on the fallback instead of flashing.
 */

/** Fired on write, because `storage` does not fire in the writing tab. */
const CHANGE_EVENT = "readalong:preference-change";

/**
 * Values storage refused to take.
 *
 * Without this the control stops *working*, not merely stops persisting: the
 * value is read back from `localStorage` on every render, so a `setItem` that
 * threw left the next read returning the old string, and ticking "Serif" did
 * nothing visible at all. That is strictly worse than the `useState` this
 * replaced, which at least held the choice for the session.
 *
 * Module-level and tiny — one entry per preference name — and it mirrors the
 * memory fallback `store.ts` already keeps for records.
 */
const fallback = new Map<string, string>();

/**
 * Drop the in-memory copies, for the settings reset.
 *
 * Without this a reset on a blocked-storage device removed nothing a reader
 * could see: the values are served from this map, so they stayed in effect and
 * the control looked broken. `store.ts` cannot reach in here, which is why the
 * reset calls it rather than inferring it.
 */
export const clearPreferenceFallback = (): number => {
  const removed = fallback.size;
  fallback.clear();
  if (removed > 0) window.dispatchEvent(new Event(CHANGE_EVENT));
  return removed;
};

const read = (key: string): string | null => {
  try {
    const stored = window.localStorage.getItem(key);
    // Storage wins when it has the value: a second tab may have changed it.
    if (stored !== null) return stored;
  } catch {
    /* storage refused the read; fall through to whatever is in memory */
  }
  return fallback.get(key) ?? null;
};

const write = (key: string, value: string): void => {
  // Memory first, so the control responds even when the write below throws.
  fallback.set(key, value);
  try {
    window.localStorage.setItem(key, value);
    // Stored successfully, so memory is no longer the source of truth and
    // keeping a copy would shadow a change made in another tab.
    fallback.delete(key);
  } catch {
    /* private browsing, or quota; the choice will not survive a reload */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
};

const subscribe = (onChange: () => void): (() => void) => {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
};

/**
 * A preference with a fixed set of values.
 *
 * `parse` decides what a stored string means, including what an absent or
 * unrecognized one means. It must be total: a value written by an older build —
 * these are unversioned, deliberately — has to resolve to something usable
 * rather than crash the screen that reads it.
 */
export const usePreference = <T>(
  name: string,
  parse: (stored: string | null) => T,
  serialize: (value: T) => string,
): readonly [T, (value: T) => void] => {
  const key = preferenceKey(name);

  const getSnapshot = useCallback(() => parse(read(key)), [key, parse]);
  // The server has no storage, so it renders whatever `parse(null)` gives —
  // which is the same thing the client shows before hydration, so there is no
  // flash of a different value.
  const getServerSnapshot = useCallback(() => parse(null), [parse]);

  const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = useCallback(
    (next: T) => write(key, serialize(next)),
    [key, serialize],
  );

  return [value, set] as const;
};

/** A preference that is on or off. Absent means `fallback`. */
export const parseBoolean =
  (fallback: boolean) =>
  (stored: string | null): boolean =>
    stored === null ? fallback : stored === "true";

export const serializeBoolean = (value: boolean): string => String(value);

/**
 * A preference drawn from a fixed list.
 *
 * Anything not in the list resolves to `fallback`, which covers both an absent
 * value and one written by a build that offered a choice this one does not.
 */
export const parseOneOf =
  <T extends string | number>(allowed: readonly T[], fallback: T) =>
  (stored: string | null): T => {
    if (stored === null) return fallback;
    const match = allowed.find((option) => String(option) === stored);
    return match ?? fallback;
  };

export const serializeOneOf = <T extends string | number>(value: T): string =>
  String(value);
