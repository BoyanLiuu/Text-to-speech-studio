import type { ReactNode } from "react";
import { MOCK_API_ENABLED } from "@/mocks/enabled";

/**
 * Renders its children only in a build where the mock API is permitted.
 *
 * Distinct from `MockApiBoundary`, and the distinction is what this file exists
 * to hold. They were one component and answered two questions:
 *
 *  - **"Is the service worker serving yet?"** — the private routes' question.
 *    Meaningless once the mock is not the API, so that gate passes through in a
 *    real build and the workspace renders against real route handlers.
 *  - **"Does mock sign-in exist in this build at all?"** — this one. Still a
 *    hard no, because writing a session IS the grant: the screen hands an
 *    allowlisted account to whoever clicks a button, and §1 forbids it on
 *    anything reachable.
 *
 * Conflating them cost both. While the shared gate blocked everything, the real
 * backend was unreachable from a browser; the moment it passed through, the
 * sign-in screen rendered buttons that threw `assertMockApiEnabled` on click —
 * a page offering an action it cannot perform, which is worse than the honest
 * refusal it replaced.
 *
 * A Server Component: `MOCK_API_ENABLED` reads a `NEXT_PUBLIC_` variable that is
 * inlined at build time, so the decision is made before any JavaScript ships and
 * the mock sign-in component is not in the bundle of a real build at all.
 */
export const MockOnly = ({
  children,
  instead,
}: {
  children: ReactNode;
  /** What to render in a build without the mock. */
  instead: ReactNode;
}) => (MOCK_API_ENABLED ? <>{children}</> : <>{instead}</>);
