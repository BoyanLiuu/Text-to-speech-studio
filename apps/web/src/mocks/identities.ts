import type { Session } from "@readalong/shared/contracts";

/**
 * The mock identities phase 1 runs as. Two of them, because one proves nothing:
 * every list the mock API serves is owner-scoped, and the only way to see that
 * the scoping is real is to switch user and watch the data change. The third is
 * authenticated but NOT allowlisted — D009 makes those different states, and
 * the access-denied path has to be reachable to be designed.
 *
 * `mock: true` is on every one of them. Nothing here may ever exist in a
 * production build; `assertMockAuthAllowed` below is the guard.
 */
export const MOCK_IDENTITIES = {
  boyan: {
    userId: "user_mock_boyan",
    displayName: "Boyan Liu",
    email: "boyan@example.test",
    allowlisted: true,
    mock: true,
  },
  reader: {
    userId: "user_mock_reader",
    displayName: "Second Reader",
    email: "reader@example.test",
    allowlisted: true,
    mock: true,
  },
  outsider: {
    userId: "user_mock_outsider",
    displayName: "Not On The List",
    email: "outsider@example.test",
    allowlisted: false,
    mock: true,
  },
} as const satisfies Record<string, Session>;

export type MockIdentityKey = keyof typeof MOCK_IDENTITIES;

export const MOCK_IDENTITY_KEYS = Object.keys(
  MOCK_IDENTITIES,
) as MockIdentityKey[];

export const DEFAULT_IDENTITY_KEY: MockIdentityKey = "boyan";

/**
 * `Object.hasOwn`, not `in`. `in` walks the prototype chain, so `"toString"`,
 * `"constructor"`, `"valueOf"` and `"__proto__"` all passed as valid identity
 * keys — and a session set to `"constructor"` then reached
 * `sessionSchema.parse()` with a *function*, throwing inside the handler. The
 * user saw "Could not read your session" instead of simply being signed out.
 */
export const isMockIdentityKey = (value: unknown): value is MockIdentityKey =>
  typeof value === "string" && Object.hasOwn(MOCK_IDENTITIES, value);

// The guard that keeps these identities from being handed out lives in
// `./enabled.ts` and is called from `startMockApi()` and the mock sign-in
// screen. It is not here, and it is not keyed off `NODE_ENV` — see that file.
