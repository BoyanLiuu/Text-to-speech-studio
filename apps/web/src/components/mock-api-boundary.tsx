"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { MOCK_API_ENABLED } from "@/mocks/enabled";

/**
 * Wrap the parts of the app that cannot function without the mock API.
 *
 * **Not the root.** This used to sit in `providers.tsx`, wrapping every page
 * from the root layout, which meant the fail-closed mock guard took the public
 * surface down with it: in any build without `NEXT_PUBLIC_MOCK_API=enabled` —
 * including the documented `pnpm build && pnpm start` — the landing page and
 * the demos rendered "This build has no backend" instead of their content.
 * Those routes make no API call at all, and D025 is explicit that the demos
 * need no account. Root placement also cost the public pages their
 * server-rendered HTML, because the gate is `ssr: false`.
 *
 * So it goes around the private route groups and the sign-in screen, and
 * nowhere else. A route that needs no API gets no gate.
 *
 * ### And nothing at all once the mock is not the backend
 *
 * The question this gate answers is "is the service worker serving yet", which
 * only has meaning while the service worker IS the API. Since M05 there are real
 * route handlers, so a build without `NEXT_PUBLIC_MOCK_API` has a backend —
 * `MOCK_IDENTITY=enabled pnpm dev:real` talks to Postgres and a worker.
 *
 * Leaving the gate in that path made the entire private surface — home, library,
 * every document, the jobs list, usage and the reader — render "This build has
 * no backend" against a backend that was running and answering. The whole of
 * M05 and M06 was unreachable from a browser, and no test saw it because the
 * tests drive either the mock or the routes directly, never the app against the
 * real API. `mock-api-gate.tsx` predicted its own removal "at M05"; this is the
 * part of that which could not wait.
 *
 * `dynamic(..., { ssr: false })` is required and must stay: `msw` declares
 * `"node": null` for its `./browser` export, so the gate's module cannot be
 * resolved in the server-rendering graph at all. A static import fails
 * `pnpm build`. This file is the client boundary that lets a Server Component
 * layout use it.
 */
const MockApiGate = dynamic(() => import("./mock-api-gate"), { ssr: false });

export const MockApiBoundary = ({ children }: { children: ReactNode }) =>
  // `children` is passed from a Server Component layout, so it stays
  // server-rendered either way — only the gate itself is client-only.
  MOCK_API_ENABLED ? <MockApiGate>{children}</MockApiGate> : <>{children}</>;
