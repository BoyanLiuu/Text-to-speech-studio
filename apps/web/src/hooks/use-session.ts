"use client";

import { sessionSchema, type Session } from "@readalong/shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiGetNullable } from "@/lib/api-client";
import { clearDraft } from "@/features/editor/draft-store";
import {
  activeIdentityKey,
  signIn as writeSignIn,
  signOut as writeSignOut,
  subscribeToSession,
} from "@/mocks/session";
import { MOCK_IDENTITIES, type MockIdentityKey } from "@/mocks/identities";

export const sessionQueryKey = ["session"] as const;

/**
 * The signed-in user, or `null`. Read from `/api/v1/session` rather than from
 * the local store directly, so that this hook does not have to change at M09
 * when Clerk replaces the mock: the endpoint stays, its implementation moves.
 */
export const useSession = () => {
  const queryClient = useQueryClient();

  const query = useQuery<Session | null>({
    queryKey: sessionQueryKey,
    queryFn: ({ signal }) =>
      apiGetNullable("/api/v1/session", sessionSchema, { signal }),
    // The session is the root of every account-scoped cache below it, so it is
    // never served stale.
    staleTime: 0,
  });

  // Another tab signing out, or this tab switching identity, must invalidate
  // every cached query — not just the session. All private data below is keyed
  // by an account that no longer applies.
  useEffect(
    () =>
      subscribeToSession(() => {
        void queryClient.invalidateQueries();
      }),
    [queryClient],
  );

  return query;
};

/**
 * Sign-in and sign-out, plus the cache clearing each one requires.
 *
 * `clear()` rather than `invalidateQueries()` on sign-out: invalidation keeps
 * the previous account's data in memory and refetches it, which would show one
 * user's library to the next for as long as the request takes.
 * FEATURE_ARCHITECTURE.md §7 requires signout to clear private in-memory state.
 */
export const useSessionActions = () => {
  const queryClient = useQueryClient();

  return {
    signIn: (key: MockIdentityKey) => {
      queryClient.clear();
      writeSignIn(key);
    },
    signOut: () => {
      queryClient.clear();

      // An unsaved draft is private by definition, and phase 1's sign-in needs
      // no credential — so on a shared device the next person could pick an
      // identity and be offered back the previous one's unfinished text. The
      // document records carry the same exposure and are left alone (they are
      // fixtures); a half-written draft is the one thing here nobody intended
      // anyone else to see.
      //
      // The identity is read from the store at click time, **not** from the
      // session query's render-time data. The sign-out button renders before
      // that query resolves, so clicking it in the first few hundred
      // milliseconds of a page load left `userId` null and skipped the clear
      // entirely — exactly the window the exposure lives in.
      const key = activeIdentityKey();
      if (key !== null) clearDraft(MOCK_IDENTITIES[key].userId);

      writeSignOut();
    },
  };
};
