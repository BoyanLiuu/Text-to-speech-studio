/**
 * Whether the mock API and mock sign-in are permitted to run.
 *
 * **This is a security control, not a convenience switch.** Phase 1 ships a
 * sign-in screen that hands out an allowlisted session to whoever clicks a
 * button. That is correct for a local prototype and catastrophic anywhere
 * reachable, because the allowlist is the only thing standing between a visitor
 * and a paid Polly call.
 *
 * It is keyed off an explicit opt-in rather than `NODE_ENV`, for a reason worth
 * recording: `next start` runs with `NODE_ENV === "production"`, so a
 * production check would also have blocked the Playwright suite, which drives a
 * real production build. Worse, it fails *open* under the condition that
 * matters — someone running `next build && next start` on a server gets a
 * working mock sign-in, which is exactly the deployment this is meant to stop.
 *
 * So the flag is required, and its absence disables everything. A Vercel
 * deployment that nobody deliberately configured as a prototype serves no mock
 * API, no mock identities, and therefore no way in.
 *
 * `NEXT_PUBLIC_` because the check runs in the browser; the value is not a
 * secret, it is a declaration.
 */
export const MOCK_API_ENABLED = process.env.NEXT_PUBLIC_MOCK_API === "enabled";

/**
 * Throws unless mocks are explicitly enabled. Called at the two places a mock
 * can actually grant something: starting the worker that serves every private
 * endpoint, and writing a session from the mock sign-in screen.
 *
 * It throws rather than returning false because there is no safe partial
 * behaviour here. A silent no-op would leave the sign-in buttons on screen,
 * doing nothing, and the next person would "fix" them.
 */
export const assertMockApiEnabled = (context: string): void => {
  if (MOCK_API_ENABLED) return;
  throw new Error(
    `${context} requires NEXT_PUBLIC_MOCK_API="enabled". Mock authentication ` +
      "hands an allowlisted session to anyone who asks and must never run on " +
      "a reachable deployment. See src/mocks/enabled.ts and " +
      "FEATURE_ARCHITECTURE.md §1.",
  );
};
